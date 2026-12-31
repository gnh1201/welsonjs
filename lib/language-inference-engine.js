// language-inference-engine.js
// Copyright 2019-2025, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Language Inference Engine (e.g., NLP, LLM) services integration
//
// SECURITY NOTICE
// A LLM service requires an internet connection, and data may be transmitted externally. Please the terms of use and privacy policy.
// - OpenAI: https://openai.com/policies/row-privacy-policy/
// - Anthropic: https://www.anthropic.com/legal/privacy
// - Groq: https://groq.com/privacy-policy/
// - Mistral: https://mistral.ai/terms/
// - xAI: https://x.ai/legal/privacy-policy
// - Google Gemini: https://developers.google.com/idx/support/privacy
// - DeepSeek: https://chat.deepseek.com/downloads/DeepSeek%20Privacy%20Policy.html
// - Moonshot: https://kimi.moonshot.cn/user/agreement/userPrivacy
// - AlibabaCloud: https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy
// - ClovaStudio: https://clova-x.naver.com/ai_policies
// - FriendIAI: https://friendli.ai/privacypolicy
// - Catswords AI: https://policy.catswords.social/site_terms.html
// - Nodecode: https://nodecode.ai/zero-data-retention
// - Atlas Cloud: https://www.atlascloud.ai/privacy
// - Atlara: https://atlara.ai/privacy
// - Hopscotch: https://hopscotchlabs.ai/privacy
// - TrustedRouter: https://trustedrouter.com/privacy?utm_source=welsonjs
// - bf16.ai: https://bf16.ai/privacy
// - Infer: https://infer.flow7.org/privacy
// - AI API (aiapi.network): https://aiapi.network/privacy
// 
var HTTP = require("lib/http");
var LEGACY_KEY_USED = {};   // provider -> when its key last came from the legacy name (ms)
var LEGACY_KEY_RECHECK = 300000;   // the new name is asked first again after this many ms
var CRED = require("lib/credentials");
var GUARD = require("lib/llm-guard");
var LlamaCpp = require("lib/llamacpp");

// The numbers.js functions that work in WelsonJS (app.js loads numbers.js 0.7.0.1,
// numbers.js 0.7.0 with the WelsonJS fixes, as the global numbers, after the core-js polyfills it needs).
var MATH_MESSAGE = "For math, use the global numbers object (numbers.js 0.7.0.1, already loaded, no require): " +
    "numbers.basic: sum, product, max, min, range, factorial, binomial, permutation, gcd, lcm, egcd, divMod, powerMod, modInverse, numbersEqual(a, b, epsilon); " +
    "numbers.statistic: mean, median, mode, quantile(arr, k, q), standardDev and covariance (population), correlation, report, " +
    "linearRegression(xs, ys) and exponentialRegression(ys) (both return a function of x), rSquared; " +
    "numbers.matrix (2D arrays): addition, subtraction, scalar, multiply, transpose, identity, zeros, dotproduct, determinant, inverse, " +
    "lupDecomposition, rowReduce, vectorNorm, matrixNorm; " +
    "numbers.prime: simple, factorization, sieve, coprime, millerRabin; " +
    "numbers.calculus: adaptiveSimpson(f, a, b, epsilon), Riemann(f, a, b, n), MonteCarlo(f, n, [a1, b1], [a2, b2], ...), " +
    "limit(f, x, 'left' | 'right' | 'middle'), pointDiff, LanczosGamma; new numbers.complex(re, im); " +
    "numbers.dsp.fft (length a power of 2); numbers.generate.fibonacci, collatz; numbers.random.sample, numbers.random.distribution.normal. " +
    "Numbers are doubles: integers are exact only up to 2^53 (factorial only up to 18). " +
    "Compare non-integers with a tolerance. numbers.random and Math.random are not cryptographically secure.";

var BIAS_MESSAGE = "Write all future code examples in JavaScript ES3 using the exports variable. " +
    "Include a test method with the fixed name test. " +
    "Respond exclusively in code without blocks. " + MATH_MESSAGE;

var ENGINE_PROFILES = {
    "openai": {
        "type": "llm",
        "availableModels": [
            "gpt-4o-mini",
            "gpt-4o",
            "o1",
            "o1-mini",
            "o3-mini",
            "gpt-4-turbo",
            "gpt-3.5-turbo"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.openai.com/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [{
                    "role": "developer",
                    "content": BIAS_MESSAGE
                }, {
                    "role": "user",
                    "content": message
                }],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "anthropic": {
        "type": "llm",
        "availableModels": [
            "claude-3-5-sonnet-20241022"
        ],
        "headers": {
            "Content-Type": "application/json",
            "x-api-key": "{apikey}",
            "anthropic-version": "2023-06-01"
        },
        "url": "https://api.anthropic.com/v1/messages",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "system": BIAS_MESSAGE,
                "messages": [
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "max_tokens": 1024,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.content.reduce(function(a, x) {
                    if (x.type == "text") {
                        a.push(x.text);
                    } else {
                        a.push("Not supported type: " + x.type);
                    }
                    
                    return a;
                }, []);
            }
        }
    },
    "groq": {
        "type": "llm",
        "availableModels": [
            "llama-3.1-8b-instant"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.groq.com/openai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "xai": {
        "type": "llm",
        "availableModels": [
            "grok-2-latest"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.x.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            return response.choices.reduce(function(a, x) {
                a.push(x.message.content);
                
                return a;
            }, []);
        }
    },
    "gemini": {
        "type": "llm",
        "availableModels": [
            "gemini-2.0-flash",
            "gemini-1.5-flash"
        ],
        "headers": {
            "Content-Type": "application/json"
        },
        "url": "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={apikey}",
        "wrap": function(model, message, temperature) {
            return {
                "contents": [{
                    "role": "system",
                    "parts": [{
                        "text": BIAS_MESSAGE
                    }]
                }, {
                    "role": "user",
                    "parts": [{
                        "text": message
                    }]
                }],
                "generationConfig": {
                    "temperature": temperature
                }
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response["candidates"].reduce(function(a, x) {
                    x.content.parts.forEach(function(part) {
                        if ("text" in part) {
                            a.push(part.text);
                        } else {
                            a.push("Not supported type");
                        }
                    });
                    return a;
                }, []);
            }
        }
    },
    "mistral": {
        "type": "llm",
        "availableModels": [
            "ministral-8b-latest"
        ],
        "url": "https://api.mistral.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "deepseek": {
        "type": "llm",
        "availableModels": [
            "deepseek-chat"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.deepseek.com/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "moonshot": {
        "type": "llm",
        "availableModels": [
            "moonshot-v1-8k"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.moonshot.cn/v1",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "clovastudio": {
        "type": "llm",
        "availableModels": [
            "HCX-003",
            "HCX-DASH-001"
        ],
        "headers": {
            "Authorization": "Bearer {apikey}",
            "NCP-CLOVASTUDIO-REQUEST-ID": "",
            "Content-Type": "application/json",
            "Accept": "application/json"
        },
        "url": "https://clovastudio.stream.ntruss.com/testapp/v1/chat-completions/{model}",
        "wrap": function(model, message, temperature) {
            return {
                "topK": 0,
                "includeAiFilters": true,
                "maxTokens": 4096,
                "temperature": temperature,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stopBefore": [],
                "repeatPenalty": 5.0,
                "topP": 0.8
            };
        },
        "callback": function(response) {
            if (response.status.code != "20000") {
                return ["Error: " + response.status.message];
            } else {
                return [response.result.message];
            }
        }
    },
    "alibabacloud": {
        "type": "llm",
        "availableModels": [
            "qwen-plus",
            "qwen-max",
            "qwen-turbo"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "friendiai": {
        "type": "llm",
        "availableModels": [
            "LGAI-EXAONE/K-EXAONE-236B-A23B",
            "MiniMaxAI/MiniMax-M2.1",
            "zai-org/GLM-4.6",
            "meta-llama-3.1-8b-instruct",
            "mistralai/Magistral-Small-2506",
            "skt/A.X-3.1",
            "Qwen/Qwen3-235B-A22B-Thinking-2507",
            "Qwen/Qwen3-235B-A22B-Instruct-2507",
            "meta-llama-3.3-70b-instruct",
            "mistralai/Devstral-Small-2505",
            "google/gemma-3-27b-it",
            "Qwen/Qwen3-32B",
            "meta-llama/Llama-4-Scout-17B-16E-Instruct",
            "Qwen/Qwen3-30B-A3B",
            "meta-llama/Llama-4-Maverick-17B-128E-Instruct",
            "mistralai/Mistral-Small-3.1-24B-Instruct-2503",
            "deepseek-ai/DeepSeek-V3.1",
            "skt/A.X-4.0",
            "naver-hyperclovax/HyperCLOVAX-SEED-Think-14B",
            "LGAI-EXAONE/EXAONE-4.0.1-32B"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.friendli.ai/serverless/v1",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [{
                    "role": "system",
                    "content": BIAS_MESSAGE
                }, {
                    "role": "user",
                    "content": message
                }],
                "temperature": temperature,
                "stream": false,
                "parse_reasoning": true,
                "chat_template_kwargs": {
                    "enable_thinking": true
                }
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "orcarouter": {
        "type": "llm",
        "availableModels": [
            "orcarouter/auto"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.orcarouter.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);
                    
                    return a;
                }, []);
            }
        }
    },
    "cheaperinference": {
        "type": "llm",
        "availableModels": [
            "gpt-5.4-mini",
            "gpt-5.4"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.cheaperinference.com/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);

                    return a;
                }, []);
            }
        }
    },
    "martllm": {
        "type": "llm",
        "availableModels": [
            "deepseek/deepseek-v4.1-flash",
            "openai/gpt-5.4-mini",
            "openai/gpt-5.4"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.martllm.com/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);

                    return a;
                }, []);
            }
        }
    },
    "nodecode": {
        "type": "llm",
        "availableModels": [
            "nodecode-cyber-v1"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.nodecode.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "atlascloud": {
        "type": "llm",
        "availableModels": [
            "deepseek-ai/deepseek-v4-flash",
            "deepseek-ai/deepseek-v4-pro",
            "moonshotai/kimi-k3",
            "zai-org/glm-5.3",
            "qwen/qwen3.7-plus"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.atlascloud.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                // Atlas Cloud reports request errors as {"code": 401, "msg": "unauthorized"}
                if (typeof response.msg === "string" && response.msg) {
                    return ["Error: " + response.msg + ("code" in response ? " (" + response.code + ")" : "")];
                }
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "atlara": {
        "type": "llm",
        "availableModels": [
            "DeepSeek-V4.1-Flash",
            "GLM-5.3",
            "qwen/qwen3.8-27b",
            "claude-haiku-5.5",
            "gemini-3.8-flash"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.atlara.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "hopscotch": {
        "type": "llm",
        "availableModels": [
            "z-ai/glm-5.3",
            "google-aistudio/gemini-4-neon",
            "z-ai/glm-5.3-flash"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.hopscotchlabs.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "trustedrouter": {
        "type": "llm",
        "availableModels": [
            "deepseek/deepseek-v4-flash",
            "deepseek/deepseek-v4.1-flash",
            "anthropic/claude-sonnet-5.5",
            "openai/gpt-5.4",
            "google/gemini-3.8-flash",
            "x-ai/grok-4.7",
            "qwen/qwen4-max",
            "moonshotai/kimi-k3.1-pro",
            "z-ai/glm-5.3",
            "mistralai/mistral-large-4",
            "meta-llama/llama-4-maverick",
            "minimax/minimax-m4"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}",
            "X-Title": "WelsonJS"
        },
        "url": "https://api.trustedrouter.com/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "bf16": {
        "type": "llm",
        "availableModels": [
            "deepseek/deepseek-v4.1-flash-uncensored",
            "deepseek/deepseek-v4.1-flash-uncensored-fast",
            "qwen/qwen4-35b-a3b-uncensored",
            "zai-org/glm-5.3-flash-uncensored",
            "zai-org/glm-5.3-uncensored",
            "zai-org/glm-5.4-uncensored",
            "moonshotai/kimi-k3.1-pro-uncensored",
            "bf16/auto",
            "bf16/auto:fast",
            "bf16/auto:coding",
            "bf16/auto:reasoning"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.bf16.ai/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "infer": {
        "type": "llm",
        "availableModels": [
            "infer/claude-sonnet-5-6:low-cost",
            "infer/claude-opus-5-6:low-cost",
            "infer/gpt-6.3-astra:low-cost",
            "infer/gpt-6.2-sol:low-cost",
            "infer/grok-4.7:low-cost"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://infer.flow7.org/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "aiapi-network": {
        "type": "llm",
        "availableModels": [
            "deepseek-v4.1-flash",
            "glm-5.3-flash",
            "gpt-6.1-terra"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.aiapi.network/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            var payload = {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "stream": false
            };
            if (typeof temperature === "number" && isFinite(temperature)) {
                payload.temperature = temperature;
            }
            return payload;
        },
        "callback": function(response) {
            if (!response || typeof response !== "object") {
                return ["Error: Empty or invalid response"];
            }
            if ("error" in response && response.error) {
                var errMsg;
                if (typeof response.error === "object") {
                    errMsg = response.error.message ? String(response.error.message) : JSON.stringify(response.error);
                } else {
                    errMsg = String(response.error);
                }
                return ["Error: " + errMsg];
            }
            if (!response.choices || !response.choices.length) {
                return ["Error: No choices returned"];
            }
            var results = response.choices.reduce(function(a, x) {
                if (x && x.message && typeof x.message.content === "string") {
                    a.push(x.message.content);
                }
                return a;
            }, []);
            return results.length ? results : ["Error: No text content returned"];
        }
    },
    "llamacpp": {
        "type": "llm",
        "availableModels": [
            "hy_mt2_1_8b_1_25bit",
            "frognano_4b_2609",
            "bitnet_b1_58_2b_4t"
        ],
        "url": "http://localhost:8080/v1/chat/completions",
        "headers": {
            "Content-Type": "application/json"
        },
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);

                    return a;
                }, []);
            }
        }
    },
    "cheaperinference": {
        "type": "llm",
        "availableModels": [
            "gpt-5.4-mini",
            "gpt-5.4"
        ],
        "headers": {
            "Content-Type": "application/json",
            "Authorization": "Bearer {apikey}"
        },
        "url": "https://api.cheaperinference.com/v1/chat/completions",
        "wrap": function(model, message, temperature) {
            return {
                "model": model,
                "messages": [
                    {
                        "role": "system",
                        "content": BIAS_MESSAGE
                    },
                    {
                        "role": "user",
                        "content": message
                    }
                ],
                "temperature": temperature,
                "stream": false
            };
        },
        "callback": function(response) {
            if ("error" in response) {
                return ["Error: " + response.error.message];
            } else {
                return response.choices.reduce(function(a, x) {
                    a.push(x.message.content);

                    return a;
                }, []);
            }
        }
    }
};

function LanguageInferenceEngine() {
    this.type = ""; // e.g. legacy (Legacy NLP), LLM based AI (LLM)
    this.provider = "";
    this.model = "";
    this.engineProfile = null;
    this.engineProfileURL = null;   // set by setEngineProfileURL(), for this engine only
    this.guardOptions = {};
    this.localFallbackModel = "hy_mt2_1_8b_1_25bit";
    this.localLlamaCpp = new LlamaCpp();

    this.setProvider = function(provider) {
        // UberLLM was renamed to MartLLM; keep the old provider name working.
        if (provider === "uberllm") provider = "martllm";
        this.provider = provider;
        
        this.engineProfileURL = null;
        if (this.provider in ENGINE_PROFILES) {
            this.engineProfile = ENGINE_PROFILES[provider];
            this.type = this.engineProfile.type;
            this.model = this.engineProfile.availableModels[0];
        }
        
        return this;
    };

    this.setModel = function(model) {
        this.model = model;

        return this;
    };

    this.setEngineProfileURL = function(url) {
        if (this.engineProfile == null)
            return this;

        // kept on this engine: the profile is shared by every engine, so changing its url
        // sent the prompts and API keys of the other engines to this URL too
        this.engineProfileURL = url;

        return this;
    }

    this.setGuardOptions = function(options) {
        this.guardOptions = options || {};
        return this;
    };

    this.setLocalFallbackModel = function(model) {
        this.localFallbackModel = model;
        return this;
    };

    this._inference = function(provider, model, message, temperature) {
        var profile = ENGINE_PROFILES[provider];
        // Keys of renamed providers (grok is xai, uberllm is martllm) keep working. The new
        // name comes first; after a legacy name gave the key, the new name's sources (a file
        // and a Key Vault request, each logging that it found nothing) are skipped for 5
        // minutes, so a new key is used at most 5 minutes after it is added.
        var legacy = { "xai": "grok", "martllm": "uberllm" }[provider];
        var since = legacy && LEGACY_KEY_USED[provider];
        var legacyFirst = !!since && (new Date().getTime() - since) < LEGACY_KEY_RECHECK;
        var keyName = legacyFirst ? legacy : provider;
        var apikey = CRED.get("apikey", keyName);
        if (!apikey && legacy) {
            keyName = legacyFirst ? provider : legacy;
            apikey = CRED.get("apikey", keyName);
        }
        if (legacy && apikey) {
            if (keyName === legacy) {
                if (!legacyFirst) LEGACY_KEY_USED[provider] = new Date().getTime();
            } else {
                delete LEGACY_KEY_USED[provider];
            }
        }
        var url = (provider === this.provider && this.engineProfileURL) ? this.engineProfileURL : profile.url;
        if (provider === "llamacpp") {
            // the launcher loads the model on the CPU when it fails on the NPU
            this.localLlamaCpp.loadModel(model);
            url = this.localLlamaCpp.getBaseUrl() + "/v1/chat/completions";
        }
        if (provider === "gemini") url = url.replace(/{model}/g, model).replace(/{apikey}/g, apikey);
        var response = HTTP.create("MSXML")
            .setVariables({"apikey": apikey})
            .setHeaders(profile.headers || {})
            .setRequestBody(profile.wrap(model, message, temperature))
            .open("post", url)
            .send().responseBody;
        if (typeof response === "string") {
            try { response = JSON.parse(response); }
            catch (e) { return ["Error: Malformed response - " + e.message]; }
        }
        return profile.callback(response);
    };

    this.inference = function(message, temperature) {
        if (this.engineProfile == null)
            return this;
        var outbound = String(message);
        var decision;
        try { decision = GUARD.inspect(outbound, this.guardOptions); }
        catch (e) { throw new Error("LLM request blocked: launcher LLM guard unavailable or invalid (" + e.message + ")"); }
        // Jailbreak and other always-blocked categories go nowhere, not even to the local model
        if (decision.checked) GUARD.assertAllowedCategories(decision);
        if (decision.label === "controversial") {
            outbound = GUARD.anonymize(outbound, decision);
        } else if (decision.label === "unsafe" && this.provider !== "llamacpp") {
            return this._inference("llamacpp", this.localFallbackModel, outbound, temperature);
        }
        return this._inference(this.provider, this.model, outbound, temperature);
    };
}

exports.setBiasMessage = function(biasMessage) {
    BIAS_MESSAGE = biasMessage;
};

exports.LanguageInferenceEngine = LanguageInferenceEngine;
exports.create = function() {
    return new LanguageInferenceEngine();
};

exports.VERSIONINFO = "Language Inference Engine integration version 0.1.25";
exports.AUTHOR = "gnh1201@catswords.re.kr";
exports.global = global;
exports.require = global.require;
