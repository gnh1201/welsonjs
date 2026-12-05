#include <windows.h>
#include <winrt/base.h>
#include <winrt/Windows.ApplicationModel.h>
#include <winrt/Microsoft.Windows.AI.h>
#include <winrt/Microsoft.Windows.AI.Text.h>
#include <iostream>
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
    enum class Mode { Direct, Token };

    void PrintUsage()
    {
        std::wcerr << L"Usage:\n  LafTest.exe --no-token\n  LafTest.exe --token <LAF-token>\n";
    }

    bool ParseArguments(int argc, wchar_t** argv, Mode& mode, hstring& token)
    {
        if (argc == 2 && std::wstring_view(argv[1]) == L"--no-token")
        {
            mode = Mode::Direct;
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
        auto model = LanguageModel::CreateAsync().get();
        const auto result = model.GenerateResponseAsync(L"Reply with exactly: LAFTEST_OK").get();
        std::wcout << L"Inference=Succeeded\nResponse=" << result.Text() << L"\n";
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
