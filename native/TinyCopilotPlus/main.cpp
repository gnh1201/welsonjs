// TinyCopilotPlus.cpp
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs

#include <windows.h>
#include <appmodel.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include <winrt/Microsoft.Windows.AI.h>
#include <winrt/Microsoft.Windows.AI.Text.h>

#include <cmath>
#include <cstdint>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using namespace winrt;
using namespace Windows::Data::Json;
using namespace Microsoft::Windows::AI;
using namespace Microsoft::Windows::AI::Text;

namespace
{
    constexpr wchar_t ProtocolVersion[] = L"0";
    constexpr wchar_t ServerName[] = L"TinyCopilotPlus";
    constexpr wchar_t ServerVersion[] = L"0.1.0";
    constexpr wchar_t ModelId[] = L"tinycopilotplus";

    struct RpcError
    {
        int code;
        hstring message;
        JsonObject data{ nullptr };
    };

    std::wstring Utf8ToWide(std::string_view text)
    {
        if (text.empty()) return {};
        if (text.size() > static_cast<size_t>(INT_MAX))
            throw std::runtime_error("UTF-8 input is too large");
        const int length = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(),
            static_cast<int>(text.size()), nullptr, 0);
        if (length <= 0) throw std::runtime_error("Invalid UTF-8 input");
        std::wstring result(static_cast<size_t>(length), L'\0');
        if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(),
            static_cast<int>(text.size()), result.data(), length) != length)
            throw std::runtime_error("Invalid UTF-8 input");
        return result;
    }

    std::string WideToUtf8(hstring const& text)
    {
        if (text.empty()) return {};
        const int length = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS,
            text.c_str(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
        if (length <= 0) throw std::runtime_error("Invalid UTF-16 output");
        std::string result(static_cast<size_t>(length), '\0');
        if (WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.c_str(),
            static_cast<int>(text.size()), result.data(), length, nullptr, nullptr) != length)
            throw std::runtime_error("Invalid UTF-16 output");
        return result;
    }

    JsonValue StringValue(hstring const& value)
    {
        return JsonValue::CreateStringValue(value);
    }

    JsonValue StringValue(wchar_t const* value)
    {
        return JsonValue::CreateStringValue(value);
    }

    JsonValue NumberValue(double value)
    {
        return JsonValue::CreateNumberValue(value);
    }

    JsonValue BooleanValue(bool value)
    {
        return JsonValue::CreateBooleanValue(value);
    }

    IJsonValue RequestId(JsonObject const& request, bool& hasId)
    {
        hasId = request.HasKey(L"id");
        if (!hasId) return JsonValue::CreateNullValue();

        const auto id = request.GetNamedValue(L"id");
        if (id.ValueType() != JsonValueType::String &&
            id.ValueType() != JsonValueType::Number &&
            id.ValueType() != JsonValueType::Null)
            throw RpcError{ -32600, L"Invalid request id." };
        return id;
    }

    void WriteJson(JsonObject const& response)
    {
        std::cout << WideToUtf8(response.Stringify()) << '\n' << std::flush;
    }

    void WriteError(IJsonValue const& id, int code, hstring const& message,
        JsonObject const& data = nullptr)
    {
        JsonObject error;
        error.Insert(L"code", NumberValue(code));
        error.Insert(L"message", StringValue(message));
        if (data) error.Insert(L"data", data);

        JsonObject response;
        response.Insert(L"jsonrpc", StringValue(L"2.0"));
        response.Insert(L"id", id ? id : JsonValue::CreateNullValue());
        response.Insert(L"error", error);
        WriteJson(response);
    }

    void WriteResult(IJsonValue const& id, JsonObject const& result)
    {
        JsonObject response;
        response.Insert(L"jsonrpc", StringValue(L"2.0"));
        response.Insert(L"id", id);
        response.Insert(L"result", result);
        WriteJson(response);
    }

    JsonObject ErrorData(hstring const& status, int httpStatus)
    {
        JsonObject data;
        data.Insert(L"status", StringValue(status));
        data.Insert(L"httpStatus", NumberValue(httpStatus));
        return data;
    }

    hstring ReadyStateName(AIFeatureReadyState state)
    {
        switch (state)
        {
        case AIFeatureReadyState::Ready: return L"Ready";
        case AIFeatureReadyState::NotReady: return L"NotReady";
        case AIFeatureReadyState::NotSupportedOnCurrentSystem: return L"NotSupportedOnCurrentSystem";
        case AIFeatureReadyState::DisabledByUser: return L"DisabledByUser";
        default: return L"Unknown";
        }
    }

    bool HasPackageIdentity()
    {
        UINT32 length = 0;
        const LONG result = GetCurrentPackageFamilyName(&length, nullptr);
        return result != APPMODEL_ERROR_NO_PACKAGE && result != APPMODEL_ERROR_NO_APPLICATION;
    }

    class Server
    {
    public:
        bool ShouldExit() const noexcept { return _shouldExit; }

        void Dispatch(JsonObject const& request, IJsonValue const& id, bool hasId)
        {
            hstring method;
            if (!request.HasKey(L"method") || request.GetNamedValue(L"method").ValueType() != JsonValueType::String)
            {
                if (hasId) WriteError(id, -32600, L"Invalid request: method must be a string.");
                return;
            }
            method = request.GetNamedString(L"method");
            JsonObject params;
            if (request.HasKey(L"params"))
            {
                const auto paramsValue = request.GetNamedValue(L"params");
                if (paramsValue.ValueType() != JsonValueType::Object)
                {
                    if (hasId) WriteError(id, -32600, L"Invalid request: params must be an object.");
                    return;
                }
                params = paramsValue.GetObject();
            }

            try
            {
                JsonObject result;
                if (method == L"initialize") result = Initialize(params);
                else if (method == L"models.list") result = ModelsList();
                else if (method == L"chat.generate") result = ChatGenerate(params);
                else if (method == L"shutdown")
                {
                    result = JsonObject{};
                    _shouldExit = true;
                }
                else
                {
                    if (hasId) WriteError(id, -32601, L"Method not found.");
                    return;
                }

                if (hasId) WriteResult(id, result);
            }
            catch (RpcError const& error)
            {
                if (hasId) WriteError(id, error.code, error.message, error.data);
            }
            catch (hresult_error const& error)
            {
                const auto code = static_cast<uint32_t>(error.code().value);
                std::wcerr << L"Windows AI operation failed (HRESULT 0x" << std::hex
                    << code << std::dec << L").\n";
                std::wstringstream hex;
                hex << L"0x" << std::hex << code;
                JsonObject data;
                data.Insert(L"hresult", StringValue(hex.str().c_str()));
                if (hasId) WriteError(id, -32000, L"Windows AI operation failed.", data);
            }
            catch (std::exception const&)
            {
                std::cerr << "Request processing failed.\n";
                if (hasId) WriteError(id, -32603, L"Internal error.");
            }
        }

    private:
        JsonObject Initialize(JsonObject const& params)
        {
            hstring requestedVersion;
            if (!TryGetString(params, L"protocolVersion", requestedVersion))
                throw RpcError{ -32602, L"protocolVersion must be a string." };
            if (requestedVersion != ProtocolVersion)
                throw RpcError{ -32002, L"Unsupported protocol version.", ErrorData(requestedVersion, 400) };

            _initialized = true;
            JsonObject server;
            server.Insert(L"name", StringValue(ServerName));
            server.Insert(L"version", StringValue(ServerVersion));

            JsonObject capabilities;
            JsonArray models;
            models.Append(ModelDescriptor());
            capabilities.Insert(L"models", models);
            capabilities.Insert(L"streaming", BooleanValue(false));
            capabilities.Insert(L"structuredOutput", BooleanValue(false));
            capabilities.Insert(L"cancel", BooleanValue(false));

            JsonObject result;
            result.Insert(L"protocolVersion", StringValue(ProtocolVersion));
            result.Insert(L"server", server);
            result.Insert(L"capabilities", capabilities);
            return result;
        }

        JsonObject ModelsList()
        {
            RequireInitialized();
            JsonArray models;
            models.Append(ModelDescriptor());
            JsonObject result;
            result.Insert(L"models", models);
            return result;
        }

        JsonObject ModelDescriptor()
        {
            JsonObject item;
            item.Insert(L"id", StringValue(ModelId));
            if (!HasPackageIdentity())
            {
                item.Insert(L"readyState", StringValue(L"NotSupportedOnCurrentSystem"));
                item.Insert(L"supported", BooleanValue(false));
                return item;
            }

            const auto state = LanguageModel::GetReadyState();
            item.Insert(L"readyState", StringValue(ReadyStateName(state)));
            item.Insert(L"supported", BooleanValue(state != AIFeatureReadyState::NotSupportedOnCurrentSystem));
            if (state == AIFeatureReadyState::Ready)
            {
                const auto model = GetModel();
                item.Insert(L"displayName", StringValue(model.ModelName()));
                item.Insert(L"modelVersion", StringValue(model.ModelVersion()));
            }
            return item;
        }

        JsonObject ChatGenerate(JsonObject const& params)
        {
            RequireInitialized();
            RejectUnsupportedParameters(params);

            hstring requestId;
            hstring requestedModel;
            if (!TryGetString(params, L"requestId", requestId) || requestId.empty())
                throw RpcError{ -32602, L"requestId must be a non-empty string." };
            if (!TryGetString(params, L"model", requestedModel))
                throw RpcError{ -32602, L"model must be a string." };
            if (requestedModel != ModelId)
                throw RpcError{ -32602, L"The requested model is not available." };

            if (params.HasKey(L"stream"))
            {
                const auto stream = params.GetNamedValue(L"stream");
                if (stream.ValueType() != JsonValueType::Boolean)
                    throw RpcError{ -32602, L"stream must be a boolean." };
                if (stream.GetBoolean())
                    throw RpcError{ -32020, L"Streaming is not supported by this protocol version." };
            }

            const auto messages = GetMessages(params);
            const auto state = LanguageModel::GetReadyState();
            if (state != AIFeatureReadyState::Ready)
            {
                const int httpStatus = state == AIFeatureReadyState::DisabledByUser ? 403 : 503;
                throw RpcError{ -32010, L"The Windows AI language model is not ready.",
                    ErrorData(ReadyStateName(state), httpStatus) };
            }

            auto model = GetModel();
            auto context = model.CreateContext(messages.systemPrompt);
            if (model.GetUsablePromptLength(context, messages.prompt) < messages.prompt.size())
                throw RpcError{ -32004, L"The request exceeds the model context length.",
                    ErrorData(L"PromptLargerThanContext", 400) };

            LanguageModelOptions options;
            ApplySamplingOptions(params, options);
            const auto response = model.GenerateResponseAsync(context, messages.prompt, options).get();
            const auto status = response.Status();
            if (status == LanguageModelResponseStatus::PromptBlockedByContentModeration)
                throw RpcError{ -32040, L"The prompt was blocked by content moderation.", ErrorData(L"PromptBlockedByContentModeration", 400) };
            if (status == LanguageModelResponseStatus::PromptLargerThanContext)
                throw RpcError{ -32004, L"The request exceeds the model context length.", ErrorData(L"PromptLargerThanContext", 400) };
            if (status == LanguageModelResponseStatus::ResponseBlockedByContentModeration)
            {
                JsonObject filtered;
                filtered.Insert(L"requestId", StringValue(requestId));
                filtered.Insert(L"model", StringValue(ModelId));
                filtered.Insert(L"text", StringValue(L""));
                filtered.Insert(L"finish_reason", StringValue(L"content_filter"));
                return filtered;
            }
            if (status != LanguageModelResponseStatus::Complete)
            {
                hstring statusName = L"Unknown";
                switch (status)
                {
                case LanguageModelResponseStatus::BlockedByPolicy: statusName = L"BlockedByPolicy"; break;
                case LanguageModelResponseStatus::UnsupportedLanguage: statusName = L"UnsupportedLanguage"; break;
                case LanguageModelResponseStatus::LanguageMismatch: statusName = L"LanguageMismatch"; break;
                case LanguageModelResponseStatus::InsufficientVideoRam: statusName = L"InsufficientVideoRam"; break;
                case LanguageModelResponseStatus::BlockedByGameMode: statusName = L"BlockedByGameMode"; break;
                case LanguageModelResponseStatus::Error: statusName = L"Error"; break;
                default: break;
                }
                throw RpcError{ -32000, L"Windows AI generation failed.", ErrorData(statusName, 500) };
            }

            JsonObject result;
            result.Insert(L"requestId", StringValue(requestId));
            result.Insert(L"model", StringValue(ModelId));
            result.Insert(L"text", StringValue(response.Text()));
            result.Insert(L"finish_reason", StringValue(L"stop"));
            return result;
        }

        struct PromptMessages
        {
            hstring systemPrompt;
            hstring prompt;
        };

        PromptMessages GetMessages(JsonObject const& params)
        {
            if (!params.HasKey(L"messages") || params.GetNamedValue(L"messages").ValueType() != JsonValueType::Array)
                throw RpcError{ -32602, L"messages must be an array." };
            const auto messages = params.GetNamedArray(L"messages");
            if (messages.Size() == 0) throw RpcError{ -32602, L"messages must not be empty." };

            std::wstring systemPrompt;
            std::wstring prompt;
            bool hasUserMessage = false;
            for (uint32_t index = 0; index < messages.Size(); ++index)
            {
                const auto value = messages.GetAt(index);
                if (value.ValueType() != JsonValueType::Object)
                    throw RpcError{ -32602, L"Each message must be an object." };
                const auto message = value.GetObject();
                hstring role;
                hstring content;
                if (!TryGetString(message, L"role", role) || !TryGetString(message, L"content", content))
                    throw RpcError{ -32602, L"Each message requires string role and content fields." };
                if (role == L"system")
                {
                    if (!systemPrompt.empty()) systemPrompt += L"\n\n";
                    systemPrompt += content;
                }
                else if (role == L"user")
                {
                    prompt += L"User:\n";
                    prompt += content;
                    prompt += L"\n\n";
                    hasUserMessage = true;
                }
                else if (role == L"assistant")
                {
                    prompt += L"Assistant:\n";
                    prompt += content;
                    prompt += L"\n\n";
                }
                else
                {
                    throw RpcError{ -32602, L"Only system, user, and assistant messages are supported." };
                }
            }
            if (!hasUserMessage) throw RpcError{ -32602, L"At least one user message is required." };
            prompt += L"Assistant:\n";
            return { hstring(systemPrompt), hstring(prompt) };
        }

        void ApplySamplingOptions(JsonObject const& params, LanguageModelOptions& options)
        {
            double number;
            if (TryGetNumber(params, L"temperature", number))
            {
                if (number < 0 || number > 2)
                    throw RpcError{ -32602, L"temperature must be between 0 and 2." };
                options.Temperature(static_cast<float>(number));
            }
            if (TryGetNumber(params, L"top_p", number))
            {
                if (number < 0 || number > 1)
                    throw RpcError{ -32602, L"top_p must be between 0 and 1." };
                options.TopP(static_cast<float>(number));
            }
            if (TryGetNumber(params, L"top_k", number))
            {
                if (number < 0 || number > 32064 || std::floor(number) != number)
                    throw RpcError{ -32602, L"top_k must be an integer from 0 through 32064." };
                options.TopK(static_cast<uint32_t>(number));
            }
        }

        void RejectUnsupportedParameters(JsonObject const& params)
        {
            static constexpr wchar_t const* supported[] = {
                L"requestId", L"model", L"messages", L"stream", L"temperature", L"top_p", L"top_k"
            };
            for (auto const& pair : params)
            {
                bool found = false;
                for (auto const* name : supported)
                {
                    if (pair.Key() == name) { found = true; break; }
                }
                if (!found)
                    throw RpcError{ -32602, L"Unsupported chat.generate parameter: " + pair.Key() };
            }
        }

        bool TryGetString(JsonObject const& object, wchar_t const* key, hstring& value)
        {
            if (!object.HasKey(key)) return false;
            const auto item = object.GetNamedValue(key);
            if (item.ValueType() != JsonValueType::String) return false;
            value = item.GetString();
            return true;
        }

        bool TryGetNumber(JsonObject const& object, wchar_t const* key, double& value)
        {
            if (!object.HasKey(key)) return false;
            const auto item = object.GetNamedValue(key);
            if (item.ValueType() != JsonValueType::Number) throw RpcError{ -32602, L"Sampling parameters must be numbers." };
            value = item.GetNumber();
            if (!std::isfinite(value)) throw RpcError{ -32602, L"Sampling parameters must be finite numbers." };
            return true;
        }

        void RequireInitialized() const
        {
            if (!_initialized) throw RpcError{ -32001, L"initialize must be called first." };
        }

        LanguageModel GetModel()
        {
            if (!_model) _model = LanguageModel::CreateAsync().get();
            return _model;
        }

        LanguageModel _model{ nullptr };
        bool _initialized = false;
        bool _shouldExit = false;
    };

    void ProcessLine(Server& server, std::string const& line)
    {
        JsonObject request{ nullptr };
        try
        {
            request = JsonObject::Parse(Utf8ToWide(line));
        }
        catch (...)
        {
            WriteError(JsonValue::CreateNullValue(), -32700, L"Parse error.");
            return;
        }

        bool hasId = false;
        IJsonValue id{ nullptr };
        try
        {
            id = RequestId(request, hasId);
            if (request.GetNamedString(L"jsonrpc", L"") != L"2.0")
                throw RpcError{ -32600, L"Invalid request: jsonrpc must be 2.0." };
            server.Dispatch(request, id, hasId);
        }
        catch (RpcError const& error)
        {
            if (hasId) WriteError(id, error.code, error.message, error.data);
            else WriteError(JsonValue::CreateNullValue(), error.code, error.message, error.data);
        }
        catch (hresult_error const&)
        {
            if (hasId) WriteError(id, -32600, L"Invalid request.");
        }
    }
}

int wmain()
{
    SetConsoleCP(CP_UTF8);
    SetConsoleOutputCP(CP_UTF8);
    try
    {
        init_apartment(apartment_type::multi_threaded);
        Server server;
        std::string line;
        while (!server.ShouldExit() && std::getline(std::cin, line))
        {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (!line.empty()) ProcessLine(server, line);
        }
        return 0;
    }
    catch (hresult_error const& error)
    {
        std::wcerr << L"TinyCopilotPlus startup failed (HRESULT 0x" << std::hex
            << static_cast<uint32_t>(error.code().value) << std::dec << L").\n";
        return 10;
    }
    catch (...)
    {
        std::cerr << "TinyCopilotPlus startup failed.\n";
        return 11;
    }
}
