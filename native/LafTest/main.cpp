#include <windows.h>
#include <appmodel.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.ApplicationModel.h>
#include <winrt/Microsoft.Windows.AI.h>
#include <winrt/Microsoft.Windows.AI.Text.h>
#include <cstdlib>
#include <iostream>
#include <string>
#include <string_view>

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

    void PrintUsage()
    {
        std::wcerr << L"Usage:\n"
                   << L"  LafTest.exe --no-token\n"
                   << L"  LafTest.exe --token-env        (reads the token from " << TokenVariable << L")\n"
                   << L"  LafTest.exe --token <LAF-token>\n";
    }

    bool ParseArguments(int argc, wchar_t** argv, Mode& mode, hstring& token)
    {
        if (argc == 2 && std::wstring_view(argv[1]) == L"--no-token")
        {
            mode = Mode::Direct;
            return true;
        }
        if (argc == 2 && std::wstring_view(argv[1]) == L"--token-env")
        {
            wchar_t* value = nullptr;
            size_t length = 0;
            if (_wdupenv_s(&value, &length, TokenVariable) != 0 || value == nullptr || value[0] == L'\0')
            {
                free(value);
                std::wcerr << TokenVariable << L" is not set\n";
                return false;
            }
            mode = Mode::Token;
            token = value;
            SecureZeroMemory(value, wcslen(value) * sizeof(wchar_t));
            free(value);
            return true;
        }
        if (argc == 3 && std::wstring_view(argv[1]) == L"--token" && argv[2][0] != L'\0')
        {
            mode = Mode::Token;
            token = argv[2];
            SecureZeroMemory(argv[2], wcslen(argv[2]) * sizeof(wchar_t));
            return true;
        }
        PrintUsage();
        return false;
    }

    // The LAF token is bound to one Package Family Name, so the identity is the first thing to check.
    void PrintPackageIdentity()
    {
        UINT32 length = 0;
        LONG rc = GetCurrentPackageFamilyName(&length, nullptr);
        if (rc == APPMODEL_ERROR_NO_PACKAGE)
        {
            std::wcout << L"PackageFamilyName=none (the process has no package identity)\n";
            return;
        }
        std::wstring name(length, L'\0');
        rc = GetCurrentPackageFamilyName(&length, name.data());
        if (rc != ERROR_SUCCESS)
        {
            std::wcout << L"PackageFamilyName=unknown (error " << rc << L")\n";
            return;
        }
        name.resize(length > 0 ? length - 1 : 0);
        std::wcout << L"PackageFamilyName=" << name
                   << (name == ExpectedFamilyName ? L" (matches the LAF request)\n" : L" (differs from the LAF request)\n");
    }

    int ProbeModel()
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
        std::wcout << L"ModelReadyState=" << readyName << L" ("
                   << static_cast<int>(ready) << L")\n";
        if (ready != AIFeatureReadyState::Ready)
        {
            std::wcout << L"Inference=Skipped (model is not ready; no download was started)\n";
            return 3;
        }
        const auto model = LanguageModel::CreateAsync().get();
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
    Mode mode{};
    hstring token;
    if (!ParseArguments(argc, argv, mode, token))
        return 64;
    try
    {
        init_apartment(apartment_type::multi_threaded);
        std::wcout << L"WindowsAppSDK=" << SdkLine << L"\n";
        PrintPackageIdentity();
        if (mode == Mode::Token)
        {
            const auto access = LimitedAccessFeatures::TryUnlockFeature(FeatureId, token, Attestation);
            token.clear();
            switch (access.Status())
            {
            case LimitedAccessFeatureStatus::Available:
                std::wcout << L"LAFStatus=Available\nTokenAccepted=true\n";
                break;
            case LimitedAccessFeatureStatus::AvailableWithoutToken:
                std::wcout << L"LAFStatus=AvailableWithoutToken\nTokenAccepted=not-proven\n";
                break;
            case LimitedAccessFeatureStatus::Unavailable:
                std::wcout << L"LAFStatus=Unavailable\nTokenAccepted=false\n";
                return 2;
            case LimitedAccessFeatureStatus::Unknown:
                std::wcout << L"LAFStatus=Unknown\nTokenAccepted=unknown\n";
                return 2;
            default:
                std::wcout << L"LAFStatus=Unexpected\nTokenAccepted=unknown\n";
                return 2;
            }
        }
        else
        {
            std::wcout << L"LAFUnlock=Skipped\nAccessPath=direct-without-token\n";
        }
        return ProbeModel();
    }
    catch (const hresult_error& error)
    {
        token.clear();
        std::wcerr << L"WinRTError=" << error.message().c_str()
                   << L"\nHRESULT=0x" << std::hex << static_cast<uint32_t>(error.code().value) << L"\n";
        return 10;
    }
    catch (...)
    {
        token.clear();
        std::wcerr << L"Error=Unexpected native exception\n";
        return 11;
    }
}
