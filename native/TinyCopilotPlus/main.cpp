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

#include <atomic>
#include <cerrno>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cwchar>
#include <deque>
#include <functional>
#include <iterator>
#include <mutex>
#include <optional>
#include <thread>
#include <unordered_set>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using namespace winrt;
using namespace Windows::Data::Json;
using Windows::Foundation::IAsyncInfo;
using Windows::Foundation::IAsyncOperationWithProgress;
using namespace Microsoft::Windows::AI;
using namespace Microsoft::Windows::AI::Text;

namespace
{
    constexpr wchar_t ProtocolVersion[] = L"0";
    constexpr wchar_t ServerName[] = L"TinyCopilotPlus";
    constexpr wchar_t ServerVersion[] = L"0.3.0";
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

    // Responses (worker thread), cancel results (reader thread) and chat.delta notifications
    // (Windows AI progress callbacks) are written from different threads: one line at a time.
    std::mutex OutputMutex;

    void WriteJson(JsonObject const& response)
    {
        const std::string line = WideToUtf8(response.Stringify());
        std::lock_guard<std::mutex> lock(OutputMutex);
        std::cout << line << '\n' << std::flush;
    }

    void WriteNotification(wchar_t const* method, JsonObject const& params)
    {
        JsonObject notification;
        notification.Insert(L"jsonrpc", StringValue(L"2.0"));
        notification.Insert(L"method", StringValue(method));
        notification.Insert(L"params", params);
        WriteJson(notification);
    }

    bool IsCancellation(hresult_error const& error)
    {
        return error.code() == HRESULT_FROM_WIN32(ERROR_CANCELLED) || error.code() == E_ABORT;
    }

    // Receives each new piece of text of a streamed response (the progress string of
    // GenerateResponseAsync is a delta, as measured in M0 of #570).
    using DeltaSink = std::function<void(hstring const& requestId, hstring const& delta)>;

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

        // Runs one request and writes its response. chat.generate, initialize, models.list and
        // shutdown run on the worker thread, one at a time; cancel runs on the reader thread,
        // so it reaches a generation that is running.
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
                else if (method == L"chat.generate")
                {
                    result = ChatGenerate(params, [](hstring const& requestId, hstring const& delta)
                    {
                        JsonObject deltaParams;
                        deltaParams.Insert(L"requestId", StringValue(requestId));
                        deltaParams.Insert(L"delta", StringValue(delta));
                        WriteNotification(L"chat.delta", deltaParams);
                    });
                }
                else if (method == L"cancel") result = Cancel(params);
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

        // The command-line mode calls these methods directly, so both modes share the
        // same model instance, validation and generation path.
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
            capabilities.Insert(L"streaming", BooleanValue(true));
            capabilities.Insert(L"structuredOutput", BooleanValue(true));
            capabilities.Insert(L"cancel", BooleanValue(true));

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

        // With "stream": true, each new piece of text goes to onDelta before the result is
        // returned. A cancelled request (Cancel) returns finish_reason "cancelled" with the text
        // generated until then.
        JsonObject ChatGenerate(JsonObject const& params, DeltaSink const& onDelta = nullptr)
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

            bool stream = false;
            if (params.HasKey(L"stream"))
            {
                const auto streamValue = params.GetNamedValue(L"stream");
                if (streamValue.ValueType() != JsonValueType::Boolean)
                    throw RpcError{ -32602, L"stream must be a boolean." };
                stream = streamValue.GetBoolean();
            }

            RunningRequest running(*this, requestId);
            if (running.CancelledBeforeStart()) return Result(requestId, L"", L"cancelled");

            const auto messages = GetMessages(params);
            if (!HasPackageIdentity())
                throw RpcError{ -32010, L"The Windows AI language model requires package identity; start TinyCopilotPlus through its execution alias.",
                    ErrorData(L"NotSupportedOnCurrentSystem", 503) };
            const auto state = LanguageModel::GetReadyState();
            if (state != AIFeatureReadyState::Ready)
            {
                const int httpStatus = state == AIFeatureReadyState::DisabledByUser ? 403 : 503;
                throw RpcError{ -32010, L"The Windows AI language model is not ready.",
                    ErrorData(ReadyStateName(state), httpStatus) };
            }

            const auto jsonSchema = GetJsonSchema(params);
            auto model = GetModel();
            LanguageModelOptions options;
            ApplySamplingOptions(params, options);
            DeltaSink sink = stream ? onDelta : nullptr;
            if (jsonSchema) return GenerateStructured(model, messages, *jsonSchema, options, running, sink, requestId);

            auto context = model.CreateContext(messages.systemPrompt);
            if (model.GetUsablePromptLength(context, messages.prompt) < messages.prompt.size())
                throw RpcError{ -32004, L"The request exceeds the model context length.",
                    ErrorData(L"PromptLargerThanContext", 400) };

            std::wstring cancelledText;
            const auto completed = RunGeneration(model.GenerateResponseAsync(context, messages.prompt, options),
                running, sink, requestId, cancelledText);
            if (!completed) return Result(requestId, hstring(cancelledText), L"cancelled");
            const auto& response = *completed;
            const auto status = response.Status();
            if (status == LanguageModelResponseStatus::PromptBlockedByContentModeration)
                throw RpcError{ -32040, L"The prompt was blocked by content moderation.", ErrorData(L"PromptBlockedByContentModeration", 400) };
            if (status == LanguageModelResponseStatus::PromptLargerThanContext)
                throw RpcError{ -32004, L"The request exceeds the model context length.", ErrorData(L"PromptLargerThanContext", 400) };
            // Deltas already sent cannot be withdrawn; the empty text and the finish reason say
            // that the response was blocked.
            if (status == LanguageModelResponseStatus::ResponseBlockedByContentModeration)
                return Result(requestId, L"", L"content_filter");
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

            return Result(requestId, response.Text(), L"stop");
        }

        // cancel {requestId}: cancels the running generation of that request, or marks a queued
        // one so that it returns "cancelled" without generating. Called on the reader thread.
        JsonObject Cancel(JsonObject const& params)
        {
            hstring requestId;
            if (!TryGetString(params, L"requestId", requestId) || requestId.empty())
                throw RpcError{ -32602, L"requestId must be a non-empty string." };

            hstring state = L"notFound";
            IAsyncInfo operation{ nullptr };
            {
                std::lock_guard<std::mutex> lock(_controlMutex);
                const std::wstring key(requestId);
                if (_hasRunning && _runningRequestId == key)
                {
                    _cancelRunning = true;
                    operation = _runningOperation;
                    state = L"running";
                }
                else if (_queued.count(key) != 0)
                {
                    _cancelled.insert(key);
                    state = L"queued";
                }
            }
            if (operation) CancelOperation(operation);

            JsonObject result;
            result.Insert(L"requestId", StringValue(requestId));
            result.Insert(L"state", StringValue(state));
            result.Insert(L"cancelled", BooleanValue(state != L"notFound"));
            return result;
        }

        // Cancels the running generation and every queued request (shutdown, closed stdin).
        void CancelAll()
        {
            IAsyncInfo operation{ nullptr };
            {
                std::lock_guard<std::mutex> lock(_controlMutex);
                for (auto const& key : _queued) _cancelled.insert(key);
                if (_hasRunning)
                {
                    _cancelRunning = true;
                    operation = _runningOperation;
                }
            }
            if (operation) CancelOperation(operation);
        }

        // The reader thread records each queued chat.generate, so cancel can find it.
        void NoteQueued(std::wstring const& requestId)
        {
            std::lock_guard<std::mutex> lock(_controlMutex);
            _queued.insert(requestId);
        }

        // After a chat.generate has been answered (also when it failed before it started):
        // it is no longer queued, and a cancel it did not consume is forgotten.
        void Settle(std::wstring const& requestId)
        {
            std::lock_guard<std::mutex> lock(_controlMutex);
            _queued.erase(requestId);
            _cancelled.erase(requestId);
        }

    private:
        // Marks a request as running for Cancel while ChatGenerate runs it.
        class RunningRequest
        {
        public:
            RunningRequest(Server& server, hstring const& requestId) : _server(server)
            {
                std::lock_guard<std::mutex> lock(_server._controlMutex);
                const std::wstring key(requestId);
                _cancelledBeforeStart = _server._cancelled.erase(key) != 0;
                _server._hasRunning = true;
                _server._runningRequestId = key;
                _server._runningOperation = nullptr;
                _server._cancelRunning = _cancelledBeforeStart;
            }

            ~RunningRequest()
            {
                std::lock_guard<std::mutex> lock(_server._controlMutex);
                _server._hasRunning = false;
                _server._runningRequestId.clear();
                _server._runningOperation = nullptr;
                _server._cancelRunning = false;
            }

            RunningRequest(RunningRequest const&) = delete;
            RunningRequest& operator=(RunningRequest const&) = delete;

            bool CancelledBeforeStart() const noexcept { return _cancelledBeforeStart; }

            // Records the operation; a cancel that arrived before it existed cancels it now.
            void Attach(IAsyncInfo const& operation)
            {
                bool cancel;
                {
                    std::lock_guard<std::mutex> lock(_server._controlMutex);
                    _server._runningOperation = operation;
                    cancel = _server._cancelRunning;
                }
                if (cancel) CancelOperation(operation);
            }

        private:
            Server& _server;
            bool _cancelledBeforeStart = false;
        };

        static void CancelOperation(IAsyncInfo const& operation)
        {
            try
            {
                operation.Cancel();
            }
            catch (hresult_error const& error)
            {
                std::wcerr << L"Cancelling the generation failed (HRESULT 0x" << std::hex
                    << static_cast<uint32_t>(error.code().value) << std::dec << L").\n";
            }
        }

        struct PromptMessages
        {
            hstring systemPrompt;
            hstring prompt;
        };

        // Runs a generation (plain or structured) for chat.generate: each delta goes to sink in
        // the order Windows reports it (no polling of the latest progress value, which could drop
        // pieces); deltas that arrive after the operation has finished are dropped, since the
        // result carries the full text. Returns the result, or nothing when the request was
        // cancelled, with the text generated until then in cancelledText.
        // The stream state is shared with the handler by value, because a callback may still
        // run after this method has returned.
        template <typename TResult>
        static std::optional<TResult> RunGeneration(IAsyncOperationWithProgress<TResult, hstring> const& operation,
            RunningRequest& running, DeltaSink const& sink, hstring const& requestId, std::wstring& cancelledText)
        {
            struct StreamState
            {
                std::mutex mutex;
                std::wstring streamed;
                bool finished = false;
            };
            auto streamState = std::make_shared<StreamState>();
            operation.Progress([streamState, sink, requestId](auto const&, hstring const& delta)
            {
                if (delta.empty()) return;
                std::lock_guard<std::mutex> lock(streamState->mutex);
                if (streamState->finished) return;
                streamState->streamed.append(delta.c_str(), delta.size());
                if (sink) sink(requestId, delta);
            });
            running.Attach(operation);

            auto finish = [&streamState]()
            {
                std::lock_guard<std::mutex> lock(streamState->mutex);
                streamState->finished = true;
                return streamState->streamed;
            };
            try
            {
                TResult result = operation.get();
                finish();
                return result;
            }
            catch (hresult_error const& error)
            {
                if (!IsCancellation(error))
                {
                    finish();  // no delta reaches the sink after the caller has unwound
                    throw;
                }
                cancelledText = finish();
                return std::nullopt;
            }
            catch (...)
            {
                finish();
                throw;
            }
        }

        // response_format (OpenAI's shape): absent or {"type": "text"} for plain text,
        // {"type": "json_object"} for any JSON object, or
        // {"type": "json_schema", "json_schema": {"name"?, "schema": {...}, "strict"?}}.
        // Returns the JSON schema text for structured output, or nothing for plain text.
        std::optional<hstring> GetJsonSchema(JsonObject const& params)
        {
            if (!params.HasKey(L"response_format")) return std::nullopt;
            const auto value = params.GetNamedValue(L"response_format");
            if (value.ValueType() != JsonValueType::Object)
                throw RpcError{ -32602, L"response_format must be an object." };
            const auto format = value.GetObject();
            hstring type;
            if (!TryGetString(format, L"type", type))
                throw RpcError{ -32602, L"response_format.type must be a string." };
            if (type == L"text") return std::nullopt;
            if (type == L"json_object") return hstring(L"{\"type\":\"object\"}");
            if (type != L"json_schema")
                throw RpcError{ -32602, L"response_format.type must be text, json_object or json_schema." };
            if (!format.HasKey(L"json_schema") || format.GetNamedValue(L"json_schema").ValueType() != JsonValueType::Object)
                throw RpcError{ -32602, L"response_format.json_schema must be an object." };
            const auto jsonSchema = format.GetNamedObject(L"json_schema");
            if (!jsonSchema.HasKey(L"schema") || jsonSchema.GetNamedValue(L"schema").ValueType() != JsonValueType::Object)
                throw RpcError{ -32602, L"response_format.json_schema.schema must be an object." };
            return jsonSchema.GetNamedObject(L"schema").Stringify();
        }

        // Structured output (GenerateStructuredJsonResponseAsync). The API takes no context, so a
        // system message goes at the start of the prompt.
        JsonObject GenerateStructured(LanguageModel const& model, PromptMessages const& messages, hstring const& jsonSchema,
            LanguageModelOptions const& options, RunningRequest& running, DeltaSink const& sink, hstring const& requestId)
        {
            std::wstring prompt;
            if (!messages.systemPrompt.empty())
            {
                prompt += L"System:\n";
                prompt += messages.systemPrompt;
                prompt += L"\n\n";
            }
            prompt += messages.prompt;
            const hstring fullPrompt(prompt);
            if (model.GetUsablePromptLength(model.CreateContext(L""), fullPrompt) < fullPrompt.size())
                throw RpcError{ -32004, L"The request exceeds the model context length.",
                    ErrorData(L"PromptLargerThanContext", 400) };

            std::wstring cancelledText;
            const auto completed = RunGeneration(model.GenerateStructuredJsonResponseAsync(fullPrompt, jsonSchema, options),
                running, sink, requestId, cancelledText);
            if (!completed) return Result(requestId, hstring(cancelledText), L"cancelled");
            const auto& response = *completed;
            switch (response.Status())
            {
            case GenerateStructuredJsonResponseStatus::Complete:
                return Result(requestId, response.Text(), L"stop");
            case GenerateStructuredJsonResponseStatus::PromptBlockedByContentModeration:
                throw RpcError{ -32040, L"The prompt was blocked by content moderation.", ErrorData(L"PromptBlockedByContentModeration", 400) };
            case GenerateStructuredJsonResponseStatus::PromptLargerThanContext:
                throw RpcError{ -32004, L"The request exceeds the model context length.", ErrorData(L"PromptLargerThanContext", 400) };
            case GenerateStructuredJsonResponseStatus::ResponseBlockedByContentModeration:
                return Result(requestId, L"", L"content_filter");
            case GenerateStructuredJsonResponseStatus::CompleteWithInvalidStructure:
                throw RpcError{ -32041, L"The response does not match the JSON schema.", ErrorData(L"CompleteWithInvalidStructure", 500) };
            case GenerateStructuredJsonResponseStatus::BlockedByPolicy:
                throw RpcError{ -32000, L"Windows AI generation failed.", ErrorData(L"BlockedByPolicy", 500) };
            default:
                throw RpcError{ -32000, L"Windows AI generation failed.", ErrorData(L"Error", 500) };
            }
        }

        static JsonObject Result(hstring const& requestId, hstring const& text, wchar_t const* finishReason)
        {
            JsonObject result;
            result.Insert(L"requestId", StringValue(requestId));
            result.Insert(L"model", StringValue(ModelId));
            result.Insert(L"text", StringValue(text));
            result.Insert(L"finish_reason", StringValue(finishReason));
            return result;
        }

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
                L"requestId", L"model", L"messages", L"stream", L"temperature", L"top_p", L"top_k", L"response_format"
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
        std::atomic<bool> _shouldExit{ false };

        // Shared by the worker thread (ChatGenerate) and the reader thread (Cancel).
        std::mutex _controlMutex;
        bool _hasRunning = false;
        std::wstring _runningRequestId;
        IAsyncInfo _runningOperation{ nullptr };  // the running generation, plain or structured
        bool _cancelRunning = false;
        std::unordered_set<std::wstring> _queued;
        std::unordered_set<std::wstring> _cancelled;
    };

    // The JSON-RPC mode. The main thread reads stdin and answers cancel at once, so a cancel
    // reaches a generation that is running; one worker thread runs every other request, one
    // at a time, in input order. shutdown or closed stdin cancels the running and queued
    // requests (they are answered with finish_reason "cancelled"), then the helper exits.
    class RequestLoop
    {
    public:
        explicit RequestLoop(Server& server) : _server(server) {}

        int Run()
        {
            std::thread worker([this] { Work(); });
            std::string line;
            bool shutdown = false;
            while (!shutdown && std::getline(std::cin, line))
            {
                if (!line.empty() && line.back() == '\r') line.pop_back();
                if (!line.empty()) shutdown = Read(line);
            }

            _server.CancelAll();
            {
                std::lock_guard<std::mutex> lock(_mutex);
                _closed = true;
            }
            _ready.notify_all();
            worker.join();
            return 0;
        }

    private:
        struct Job
        {
            JsonObject request{ nullptr };
            IJsonValue id{ nullptr };
            bool hasId = false;
            std::wstring requestId;   // of a chat.generate, for cancel
        };

        // Returns true when the line was a shutdown request.
        bool Read(std::string const& line)
        {
            JsonObject request{ nullptr };
            try
            {
                request = JsonObject::Parse(Utf8ToWide(line));
            }
            catch (...)
            {
                WriteError(JsonValue::CreateNullValue(), -32700, L"Parse error.");
                return false;
            }

            Job job;
            try
            {
                job.id = RequestId(request, job.hasId);
                if (!request.HasKey(L"jsonrpc") || request.GetNamedValue(L"jsonrpc").ValueType() != JsonValueType::String ||
                    request.GetNamedString(L"jsonrpc") != L"2.0")
                    throw RpcError{ -32600, L"Invalid request: jsonrpc must be 2.0." };
            }
            catch (RpcError const& error)
            {
                WriteError(job.hasId ? job.id : JsonValue::CreateNullValue(), error.code, error.message, error.data);
                return false;
            }
            catch (hresult_error const&)
            {
                if (job.hasId) WriteError(job.id, -32600, L"Invalid request.");
                return false;
            }

            hstring method;
            if (request.HasKey(L"method") && request.GetNamedValue(L"method").ValueType() == JsonValueType::String)
                method = request.GetNamedString(L"method");
            if (method == L"cancel")
            {
                _server.Dispatch(request, job.id, job.hasId);
                return false;
            }
            if (method == L"chat.generate" && request.HasKey(L"params") &&
                request.GetNamedValue(L"params").ValueType() == JsonValueType::Object)
            {
                const auto params = request.GetNamedObject(L"params");
                if (params.HasKey(L"requestId") && params.GetNamedValue(L"requestId").ValueType() == JsonValueType::String)
                {
                    job.requestId = params.GetNamedString(L"requestId");
                    if (!job.requestId.empty()) _server.NoteQueued(job.requestId);
                }
            }

            job.request = request;
            {
                std::lock_guard<std::mutex> lock(_mutex);
                _jobs.push_back(std::move(job));
            }
            _ready.notify_one();
            return method == L"shutdown";
        }

        void Work()
        {
            try
            {
                init_apartment(apartment_type::multi_threaded);
            }
            catch (hresult_error const&)
            {
                // Already in the process's multithreaded apartment.
            }

            for (;;)
            {
                Job job;
                {
                    std::unique_lock<std::mutex> lock(_mutex);
                    _ready.wait(lock, [this] { return !_jobs.empty() || _closed; });
                    if (_jobs.empty()) break;
                    job = std::move(_jobs.front());
                    _jobs.pop_front();
                }
                _server.Dispatch(job.request, job.id, job.hasId);
                if (!job.requestId.empty()) _server.Settle(job.requestId);
                if (_server.ShouldExit()) break;
            }
        }

        Server& _server;
        std::mutex _mutex;
        std::condition_variable _ready;
        std::deque<Job> _jobs;
        bool _closed = false;
    };

    // Standalone command-line mode. It drives the same Server methods as JSON-RPC, so the
    // validation, model instance and generation code are shared. Generated text goes to stdout
    // because the user asked for it on the command line; it is never written to stderr.
    namespace Cli
    {
        enum ExitCode : int
        {
            Success = 0,
            UsageError = 1,
            ModelNotReady = 2,
            ContentFiltered = 3,
            PromptTooLarge = 4,
            GenerationFailed = 5,
        };

        struct Options
        {
            bool help = false;
            bool listModels = false;
            bool readStdin = false;
            bool stream = false;
            bool hasPrompt = false;
            bool hasSystem = false;
            std::wstring prompt;
            std::wstring systemPrompt;
            bool hasTemperature = false;
            bool hasTopP = false;
            bool hasTopK = false;
            double temperature = 0;
            double topP = 0;
            double topK = 0;
        };

        struct ArgumentError
        {
            std::wstring message;
        };

        void PrintUsage()
        {
            std::cout <<
                "Usage:\n"
                "  TinyCopilotPlus.exe                        Serve JSON-RPC 2.0 on stdin/stdout (launcher mode).\n"
                "  TinyCopilotPlus.exe --list-models          Print the models and their ready state.\n"
                "  TinyCopilotPlus.exe --prompt <text> [options]\n"
                "  TinyCopilotPlus.exe --stdin [options]      Read the prompt (UTF-8) from standard input.\n"
                "\n"
                "Options:\n"
                "  --system <text>        System prompt.\n"
                "  --temperature <n>      0 to 2.\n"
                "  --top-p <n>            0 to 1.\n"
                "  --top-k <n>            Integer from 0 to 32064.\n"
                "  --stream               Write the response as it is generated.\n"
                "  --help                 Show this help.\n"
                "\n"
                "Run it through the welsonjs-tinycopilotplus.exe execution alias so that Windows supplies\n"
                "package identity. The model is never downloaded or prepared by this program.\n"
                "\n"
                "Exit codes: 0 success, 1 usage or invalid input, 2 model not ready or unsupported,\n"
                "3 blocked by content moderation, 4 prompt exceeds the context, 5 generation failed.\n";
        }

        double ParseNumber(std::wstring const& name, wchar_t const* text)
        {
            wchar_t* end = nullptr;
            errno = 0;
            const double value = std::wcstod(text, &end);
            if (end == text || *end != L'\0' || errno == ERANGE || !std::isfinite(value))
                throw ArgumentError{ name + L" requires a number." };
            return value;
        }

        Options Parse(int argc, wchar_t** argv)
        {
            Options options;
            for (int index = 1; index < argc; ++index)
            {
                const std::wstring arg = argv[index];
                auto next = [&]() -> wchar_t const*
                {
                    if (index + 1 >= argc) throw ArgumentError{ arg + L" requires a value." };
                    return argv[++index];
                };

                if (arg == L"--help" || arg == L"-h" || arg == L"/?") options.help = true;
                else if (arg == L"--list-models") options.listModels = true;
                else if (arg == L"--stdin") options.readStdin = true;
                else if (arg == L"--stream") options.stream = true;
                else if (arg == L"--prompt") { options.prompt = next(); options.hasPrompt = true; }
                else if (arg == L"--system") { options.systemPrompt = next(); options.hasSystem = true; }
                else if (arg == L"--temperature") { options.temperature = ParseNumber(arg, next()); options.hasTemperature = true; }
                else if (arg == L"--top-p") { options.topP = ParseNumber(arg, next()); options.hasTopP = true; }
                else if (arg == L"--top-k") { options.topK = ParseNumber(arg, next()); options.hasTopK = true; }
                // the argument is not echoed: it may be a prompt given without --prompt
                else throw ArgumentError{ L"Unknown option or a prompt without --prompt (argument " + std::to_wstring(index) + L")." };
            }

            if (options.help) return options;
            const bool generate = options.hasPrompt || options.readStdin;
            if (options.listModels && generate)
                throw ArgumentError{ L"--list-models cannot be combined with --prompt or --stdin." };
            if (options.hasPrompt && options.readStdin)
                throw ArgumentError{ L"Use either --prompt or --stdin, not both." };
            if (!generate && (options.hasSystem || options.stream || options.hasTemperature || options.hasTopP || options.hasTopK))
                throw ArgumentError{ L"Generation options require --prompt or --stdin." };
            return options;
        }

        std::wstring ReadStdin()
        {
            const std::string bytes{ std::istreambuf_iterator<char>(std::cin), std::istreambuf_iterator<char>() };
            std::string_view text = bytes;
            if (text.size() >= 3 && text.substr(0, 3) == "\xEF\xBB\xBF") text.remove_prefix(3);
            try
            {
                return Utf8ToWide(text);
            }
            catch (std::runtime_error const&)
            {
                throw ArgumentError{ L"Standard input is not valid UTF-8." };
            }
        }

        void WriteText(hstring const& text)
        {
            std::cout << WideToUtf8(text) << '\n' << std::flush;
        }

        void WriteDiagnostic(std::wstring const& text)
        {
            std::cerr << WideToUtf8(hstring(text)) << '\n';
        }

        int ExitCodeFor(RpcError const& error)
        {
            switch (error.code)
            {
            case -32010: return ModelNotReady;
            case -32040: return ContentFiltered;
            case -32004: return PromptTooLarge;
            case -32602: return UsageError;
            default: return GenerationFailed;
            }
        }

        int ListModels(Server& server)
        {
            const auto models = server.ModelsList().GetNamedArray(L"models");
            for (uint32_t index = 0; index < models.Size(); ++index)
            {
                const auto model = models.GetObjectAt(index);
                std::wstring line = std::wstring(model.GetNamedString(L"id"));
                line += L"\treadyState=" + std::wstring(model.GetNamedString(L"readyState"));
                line += model.GetNamedBoolean(L"supported") ? L"\tsupported=true" : L"\tsupported=false";
                if (model.HasKey(L"displayName"))
                    line += L"\tdisplayName=" + std::wstring(model.GetNamedString(L"displayName"));
                if (model.HasKey(L"modelVersion"))
                    line += L"\tmodelVersion=" + std::wstring(model.GetNamedString(L"modelVersion"));
                WriteText(hstring(line));
            }
            return Success;
        }

        int Generate(Server& server, Options const& options)
        {
            const std::wstring prompt = options.readStdin ? ReadStdin() : options.prompt;
            if (prompt.empty()) throw ArgumentError{ L"The prompt is empty." };

            JsonArray messages;
            auto addMessage = [&](wchar_t const* role, std::wstring const& content)
            {
                JsonObject message;
                message.Insert(L"role", StringValue(role));
                message.Insert(L"content", StringValue(hstring(content)));
                messages.Append(message);
            };
            if (options.hasSystem && !options.systemPrompt.empty()) addMessage(L"system", options.systemPrompt);
            addMessage(L"user", prompt);

            JsonObject params;
            params.Insert(L"requestId", StringValue(L"cli"));
            params.Insert(L"model", StringValue(ModelId));
            params.Insert(L"messages", messages);
            if (options.hasTemperature) params.Insert(L"temperature", NumberValue(options.temperature));
            if (options.hasTopP) params.Insert(L"top_p", NumberValue(options.topP));
            if (options.hasTopK) params.Insert(L"top_k", NumberValue(options.topK));

            if (!options.stream)
            {
                const auto result = server.ChatGenerate(params);
                if (result.GetNamedString(L"finish_reason") == L"content_filter")
                {
                    WriteDiagnostic(L"The response was blocked by content moderation.");
                    return ContentFiltered;
                }
                WriteText(result.GetNamedString(L"text"));
                return Success;
            }

            // --stream: write each delta as it arrives. ChatGenerate stops calling the sink before
            // it returns, so the sink may refer to this frame.
            params.Insert(L"stream", BooleanValue(true));
            std::wstring streamed;
            const auto result = server.ChatGenerate(params, [&streamed](hstring const&, hstring const& delta)
            {
                streamed.append(delta.c_str(), delta.size());
                std::cout << WideToUtf8(delta) << std::flush;
            });
            const std::wstring text(result.GetNamedString(L"text"));
            if (result.GetNamedString(L"finish_reason") == L"content_filter")
            {
                std::cout << '\n' << std::flush;
                WriteDiagnostic(L"The response was blocked by content moderation; disregard the text above.");
                return ContentFiltered;
            }
            // A delta that Windows reported after the operation finished is in the result only.
            if (text.size() > streamed.size() && text.compare(0, streamed.size(), streamed) == 0)
                std::cout << WideToUtf8(hstring(text.substr(streamed.size())));
            std::cout << '\n' << std::flush;
            return Success;
        }

        int Run(int argc, wchar_t** argv)
        {
            Options options;
            try
            {
                options = Parse(argc, argv);
            }
            catch (ArgumentError const& error)
            {
                WriteDiagnostic(error.message + L" Use --help for usage.");
                return UsageError;
            }
            if (options.help)
            {
                PrintUsage();
                return Success;
            }

            try
            {
                Server server;
                JsonObject initialize;
                initialize.Insert(L"protocolVersion", StringValue(ProtocolVersion));
                server.Initialize(initialize);
                return options.listModels ? ListModels(server) : Generate(server, options);
            }
            catch (ArgumentError const& error)
            {
                WriteDiagnostic(error.message);
                return UsageError;
            }
            catch (RpcError const& error)
            {
                std::wstring message(error.message);
                if (error.data && error.data.HasKey(L"status"))
                    message += L" (" + std::wstring(error.data.GetNamedString(L"status")) + L")";
                WriteDiagnostic(message);
                return ExitCodeFor(error);
            }
            catch (hresult_error const& error)
            {
                std::wcerr << L"Windows AI operation failed (HRESULT 0x" << std::hex
                    << static_cast<uint32_t>(error.code().value) << std::dec << L").\n";
                return GenerationFailed;
            }
            catch (std::exception const&)
            {
                std::cerr << "TinyCopilotPlus command failed.\n";
                return GenerationFailed;
            }
        }
    }
}

int wmain(int argc, wchar_t** argv)
{
    SetConsoleCP(CP_UTF8);
    SetConsoleOutputCP(CP_UTF8);
    try
    {
        init_apartment(apartment_type::multi_threaded);
        if (argc > 1) return Cli::Run(argc, argv);

        Server server;
        RequestLoop loop(server);
        return loop.Run();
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
