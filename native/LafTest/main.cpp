#include <windows.h>
#include <appmodel.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.ApplicationModel.h>
#include <winrt/Microsoft.Windows.AI.h>
#include <winrt/Microsoft.Windows.AI.Text.h>
#include <cstdlib>
#include <chrono>
#include <cstdint>
#include <atomic>
#include <cwchar>
#include <iostream>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

using namespace winrt;
using namespace Windows::ApplicationModel;
using namespace Microsoft::Windows::AI;
using namespace Microsoft::Windows::AI::Text;

namespace
{
    constexpr wchar_t FeatureId[] = L"com.microsoft.windows.ai.languagemodel";
    constexpr wchar_t Attestation[] =
        L"wbnnev551gwxy has registered their use of "
        L"com.microsoft.windows.ai.languagemodel "
        L"with Microsoft and agrees to the terms of use.";
    constexpr wchar_t ExpectedFamilyName[] = L"Catswords.WelsonJS.LocalAI_wbnnev551gwxy";
    constexpr wchar_t TokenVariable[] = L"WELSONJS_LAF_TOKEN";
#ifdef WELSONJS_WINAPPSDK2
    // sdk2\LafTest.vcxproj: Windows App SDK 2.7.0, where the Language Model APIs need no LAF unlock (since 2.6.4).
    constexpr wchar_t SdkLine[] = L"2.7 (LAF unlock not required)";
#else
    constexpr wchar_t SdkLine[] = L"1.8 (LAF unlock required)";
#endif
    enum class Mode { Direct, Token };

    struct RunOptions
    {
        Mode mode = Mode::Direct;
        hstring token;
        bool stream = false;
        uint32_t cancelAfterDeltas = 0;
    };

    void PrintUsage()
    {
        std::wcerr << L"Usage:\n"
                   << L"  LafTest.exe --no-token\n"
                   << L"  LafTest.exe --no-token --stream [--cancel-after <delta-count>]\n"
                   << L"  LafTest.exe --token-env        (reads the token from " << TokenVariable << L")\n"
                   << L"  LafTest.exe --token <LAF-token>\n";
    }

    bool ParseArguments(int argc, wchar_t** argv, RunOptions& options)
    {
        int nextArgument = 0;
        if (argc >= 2 && std::wstring_view(argv[1]) == L"--no-token")
        {
            options.mode = Mode::Direct;
            nextArgument = 2;
        }
        else if (argc >= 2 && std::wstring_view(argv[1]) == L"--token-env")
        {
            wchar_t* value = nullptr;
            size_t length = 0;
            if (_wdupenv_s(&value, &length, TokenVariable) != 0 || value == nullptr || value[0] == L'\0')
            {
                free(value);
                std::wcerr << TokenVariable << L" is not set\n";
                return false;
            }
            options.mode = Mode::Token;
            options.token = value;
            SecureZeroMemory(value, wcslen(value) * sizeof(wchar_t));
            free(value);
            nextArgument = 2;
        }
        else if (argc >= 3 && std::wstring_view(argv[1]) == L"--token" && argv[2][0] != L'\0')
        {
            options.mode = Mode::Token;
            options.token = argv[2];
            SecureZeroMemory(argv[2], wcslen(argv[2]) * sizeof(wchar_t));
            nextArgument = 3;
        }
        else
        {
            PrintUsage();
            return false;
        }

        while (nextArgument < argc)
        {
            const std::wstring_view argument(argv[nextArgument]);
            if (argument == L"--stream")
            {
                options.stream = true;
                ++nextArgument;
                continue;
            }
            if (argument == L"--cancel-after" && nextArgument + 1 < argc)
            {
                wchar_t* end = nullptr;
                const unsigned long count = std::wcstoul(argv[nextArgument + 1], &end, 10);
                if (end == argv[nextArgument + 1] || *end != L'\0' || count == 0 || count > 100000)
                {
                    std::wcerr << L"--cancel-after requires a positive delta count (1-100000)\n";
                    return false;
                }
                options.stream = true;
                options.cancelAfterDeltas = static_cast<uint32_t>(count);
                nextArgument += 2;
                continue;
            }
            PrintUsage();
            return false;
        }
        return true;
    }

    // The LAF token is bound to one Package Family Name, so the identity is the first thing to check.
    void PrintPackageIdentity(std::wostream& statusOutput)
    {
        UINT32 length = 0;
        LONG rc = GetCurrentPackageFamilyName(&length, nullptr);
        if (rc == APPMODEL_ERROR_NO_PACKAGE)
        {
            statusOutput << L"PackageFamilyName=none (the process has no package identity)\n";
            return;
        }
        std::wstring name(length, L'\0');
        rc = GetCurrentPackageFamilyName(&length, name.data());
        if (rc != ERROR_SUCCESS)
        {
            statusOutput << L"PackageFamilyName=unknown (error " << rc << L")\n";
            return;
        }
        name.resize(length > 0 ? length - 1 : 0);
        statusOutput << L"PackageFamilyName=" << name
                     << (name == ExpectedFamilyName ? L" (matches the LAF request)\n" : L" (differs from the LAF request)\n");
    }

    int ProbeModel(bool stream, uint32_t cancelAfterDeltas, std::wostream& statusOutput)
    {
        const auto ready = LanguageModel::GetReadyState();
        const wchar_t* readyName = L"Unknown";
        switch (ready)
        {
        case AIFeatureReadyState::Ready: readyName = L"Ready"; break;
        case AIFeatureReadyState::NotReady: readyName = L"NotReady"; break;
        case AIFeatureReadyState::NotSupportedOnCurrentSystem:
            readyName = L"NotSupportedOnCurrentSystem"; break;
        case AIFeatureReadyState::DisabledByUser: readyName = L"DisabledByUser"; break;
        }
        statusOutput << L"ModelReadyState=" << readyName << L" ("
                     << static_cast<int>(ready) << L")\n";
        if (ready != AIFeatureReadyState::Ready)
        {
            statusOutput << L"Inference=Skipped (model is not ready; no download was started)\n";
            return 3;
        }
        const auto model = LanguageModel::CreateAsync().get();
        if (stream)
        {
            const auto prompt = L"Write about 120 words explaining how a home garden changes through the four seasons. Use short, clear sentences.";
            using Clock = std::chrono::steady_clock;
            const auto started = Clock::now();
            auto operation = model.GenerateResponseAsync(prompt);
            std::mutex progressMutex;
            std::wstring streamedText;
            std::vector<long long> deltaIntervalsMs;
            size_t deltaCount = 0;
            long long firstDeltaMs = -1;
            long long previousDeltaMs = -1;
            std::atomic<bool> cancellationRequested{ false };
            std::atomic<long long> cancellationRequestedMs{ -1 };

            operation.Progress([&](const auto&, const hstring& progress)
            {
                if (progress.empty()) return;
                const auto now = Clock::now();
                const long long elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(now - started).count();
                size_t currentDelta;
                long long intervalMs = -1;
                {
                    std::lock_guard<std::mutex> lock(progressMutex);
                    streamedText.append(progress.c_str());
                    currentDelta = ++deltaCount;
                    if (firstDeltaMs < 0) firstDeltaMs = elapsedMs;
                    if (previousDeltaMs >= 0)
                    {
                        intervalMs = elapsedMs - previousDeltaMs;
                        deltaIntervalsMs.push_back(intervalMs);
                    }
                    previousDeltaMs = elapsedMs;
                }

                // In this diagnostic mode stdout is the response stream; timing and status go to stderr.
                std::wcout << progress.c_str() << std::flush;
                std::wcerr << L"StreamDelta=" << currentDelta << L" ElapsedMs=" << elapsedMs;
                if (intervalMs >= 0) std::wcerr << L" IntervalMs=" << intervalMs;
                std::wcerr << L"\n";

                if (cancelAfterDeltas != 0 && currentDelta >= cancelAfterDeltas &&
                    !cancellationRequested.exchange(true))
                {
                    cancellationRequestedMs.store(elapsedMs);
                    std::wcerr << L"CancellationRequestedAfterDeltas=" << currentDelta
                               << L" ElapsedMs=" << elapsedMs << L"\n";
                    try
                    {
                        operation.Cancel();
                    }
                    catch (const hresult_error& error)
                    {
                        std::wcerr << L"CancellationRequestError=" << error.message().c_str()
                                   << L" HRESULT=0x" << std::hex
                                   << static_cast<uint32_t>(error.code().value) << std::dec << L"\n";
                    }
                }
            });

            auto printStreamMetrics = [&](const hstring* finalText)
            {
                std::lock_guard<std::mutex> lock(progressMutex);
                std::wcerr << L"StreamDeltaCount=" << deltaCount << L"\n"
                           << L"FirstDeltaMs=" << firstDeltaMs << L"\n"
                           << L"StreamDeltaIntervalsMs=";
                for (size_t index = 0; index < deltaIntervalsMs.size(); ++index)
                {
                    if (index != 0) std::wcerr << L",";
                    std::wcerr << deltaIntervalsMs[index];
                }
                std::wcerr << L"\n";
                if (finalText != nullptr)
                    std::wcerr << L"StreamMatchesFinal=" << (streamedText == finalText->c_str() ? L"true" : L"false") << L"\n";
                if (cancellationRequested)
                {
                    const long long observedMs = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - started).count();
                    std::wcerr << L"CancellationObservedMs=" << observedMs
                               << L" CancellationLatencyMs=" << (observedMs - cancellationRequestedMs.load()) << L"\n";
                }
            };

            LanguageModelResponseResult result{ nullptr };
            try
            {
                result = operation.get();
            }
            catch (const hresult_error& error)
            {
                if (error.code() == HRESULT_FROM_WIN32(ERROR_CANCELLED) || error.code() == E_ABORT)
                {
                    std::wcout << L"\n";
                    printStreamMetrics(nullptr);
                    std::wcerr << L"Inference=Cancelled\nCancellationStatus=OperationCancelled\n";
                    return 5;
                }
                throw;
            }

            std::wcout << L"\n";
            const auto status = result.Status();
            const auto finalText = result.Text();
            printStreamMetrics(&finalText);
            if (status != LanguageModelResponseStatus::Complete)
            {
                const wchar_t* statusName = L"Unknown";
                switch (status)
                {
                case LanguageModelResponseStatus::InProgress: statusName = L"InProgress"; break;
                case LanguageModelResponseStatus::BlockedByPolicy: statusName = L"BlockedByPolicy"; break;
                case LanguageModelResponseStatus::PromptLargerThanContext: statusName = L"PromptLargerThanContext"; break;
                case LanguageModelResponseStatus::PromptBlockedByContentModeration: statusName = L"PromptBlockedByContentModeration"; break;
                case LanguageModelResponseStatus::ResponseBlockedByContentModeration: statusName = L"ResponseBlockedByContentModeration"; break;
                case LanguageModelResponseStatus::Error: statusName = L"Error"; break;
#ifdef WELSONJS_WINAPPSDK2
                case LanguageModelResponseStatus::UnsupportedLanguage: statusName = L"UnsupportedLanguage"; break;
                case LanguageModelResponseStatus::LanguageMismatch: statusName = L"LanguageMismatch"; break;
                case LanguageModelResponseStatus::InsufficientVideoRam: statusName = L"InsufficientVideoRam"; break;
                case LanguageModelResponseStatus::BlockedByGameMode: statusName = L"BlockedByGameMode"; break;
#endif
                default: break;
                }
                std::wcerr << L"Inference=Failed\nResponseStatus=" << statusName << L" (" << static_cast<int>(status) << L")"
                           << L"\nExtendedError=0x" << std::hex << static_cast<uint32_t>(result.ExtendedError().value)
                           << std::dec << L"\n";
                return 4;
            }
            std::wcerr << L"Inference=Succeeded\nResponseStatus=Complete\n";
            return cancellationRequested ? 6 : 0;
        }

        const auto result = model.GenerateResponseAsync(L"Reply with exactly: LAFTEST_OK").get();
        const auto status = result.Status();
        if (status != LanguageModelResponseStatus::Complete)
        {
            const wchar_t* statusName = L"Unknown";
            switch (status)
            {
            case LanguageModelResponseStatus::InProgress: statusName = L"InProgress"; break;
            case LanguageModelResponseStatus::BlockedByPolicy: statusName = L"BlockedByPolicy"; break;
            case LanguageModelResponseStatus::PromptLargerThanContext: statusName = L"PromptLargerThanContext"; break;
            case LanguageModelResponseStatus::PromptBlockedByContentModeration: statusName = L"PromptBlockedByContentModeration"; break;
            case LanguageModelResponseStatus::ResponseBlockedByContentModeration: statusName = L"ResponseBlockedByContentModeration"; break;
            case LanguageModelResponseStatus::Error: statusName = L"Error"; break;
#ifdef WELSONJS_WINAPPSDK2
            // Added in 2.4.0 (previously reported as Error) and 2.7.0 (GPU execution).
            case LanguageModelResponseStatus::UnsupportedLanguage: statusName = L"UnsupportedLanguage"; break;
            case LanguageModelResponseStatus::LanguageMismatch: statusName = L"LanguageMismatch"; break;
            case LanguageModelResponseStatus::InsufficientVideoRam: statusName = L"InsufficientVideoRam"; break;
            case LanguageModelResponseStatus::BlockedByGameMode: statusName = L"BlockedByGameMode"; break;
#endif
            default: break;
            }
            std::wcout << L"Inference=Failed\nResponseStatus=" << statusName << L" (" << static_cast<int>(status) << L")"
                       << L"\nExtendedError=0x" << std::hex << static_cast<uint32_t>(result.ExtendedError().value)
                       << std::dec << L"\n";
            return 4;
        }
        std::wcout << L"Inference=Succeeded\nResponse=" << result.Text().c_str() << L"\n";
        return 0;
    }
}

int wmain(int argc, wchar_t** argv)
{
    RunOptions options;
    if (!ParseArguments(argc, argv, options))
        return 64;
    try
    {
        init_apartment(apartment_type::multi_threaded);
        std::wostream& statusOutput = options.stream ? std::wcerr : std::wcout;
        statusOutput << L"WindowsAppSDK=" << SdkLine << L"\n";
        PrintPackageIdentity(statusOutput);
        if (options.mode == Mode::Token)
        {
            const auto access = LimitedAccessFeatures::TryUnlockFeature(FeatureId, options.token, Attestation);
            options.token.clear();
            switch (access.Status())
            {
            case LimitedAccessFeatureStatus::Available:
                statusOutput << L"LAFStatus=Available\nTokenAccepted=true\n";
                break;
            case LimitedAccessFeatureStatus::AvailableWithoutToken:
                statusOutput << L"LAFStatus=AvailableWithoutToken\nTokenAccepted=not-proven\n";
                break;
            case LimitedAccessFeatureStatus::Unavailable:
                statusOutput << L"LAFStatus=Unavailable\nTokenAccepted=false\n";
                return 2;
            case LimitedAccessFeatureStatus::Unknown:
                statusOutput << L"LAFStatus=Unknown\nTokenAccepted=unknown\n";
                return 2;
            default:
                statusOutput << L"LAFStatus=Unexpected\nTokenAccepted=unknown\n";
                return 2;
            }
        }
        else
        {
            statusOutput << L"LAFUnlock=Skipped\nAccessPath=direct-without-token\n";
        }
        if (options.stream)
            std::wcerr << L"StreamMode=enabled (generated text is written to stdout; diagnostics to stderr)\n";
        return ProbeModel(options.stream, options.cancelAfterDeltas, statusOutput);
    }
    catch (const hresult_error& error)
    {
        options.token.clear();
        std::wcerr << L"WinRTError=" << error.message().c_str()
                   << L"\nHRESULT=0x" << std::hex << static_cast<uint32_t>(error.code().value) << L"\n";
        return 10;
    }
    catch (...)
    {
        options.token.clear();
        std::wcerr << L"Error=Unexpected native exception\n";
        return 11;
    }
}
