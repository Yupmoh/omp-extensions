# omp-extensions

Moh's omp extensions, installed as one omp plugin on every machine (Mac and Windows).

| Extension | What it does |
|---|---|
| `litellm-effort-ladders.ts` | Shows the effort levels and default each model declares on the LiteLLM proxy (e.g. `max` for Mistral GLM-5.3 Flash). Remove once omp reads them itself (oh-my-pi #16461). |
| `image-payload-guard.ts` | Shrinks large tool screenshots and drops the oldest images so requests stay under Anthropic's 32 MB limit. |
| `litellm-tool-cache-control.ts` | Fixes the Claude 400 `cache_control may not be specified within tool_result.content` that started with omp 19.4.7. Moves omp's prompt-cache marker from inside a tool result to the tool message, where LiteLLM puts it on the `tool_result` block. Prompt caching keeps working. Remove once omp fixes this itself. |

## Install (each machine)

```sh
omp plugin install git@github.com:Yupmoh/omp-extensions.git
```

All omp installs on a machine that share `~/.omp` (system and Tern) pick it up. Restart open sessions.

## Update after pushing changes

```sh
omp plugin upgrade omp-extensions
```
