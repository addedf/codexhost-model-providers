# 模型供应商 · Model Providers

给 CodexHost 桌面端的模型列表增加带供应商名称的选项。同一个模型可以同时出现在多个网关下，例如 `model-pro · Studio` 和 `model-pro · Lab`。选择某个模型只影响对应的聊天，保留 Codex 的全局默认供应商。

**[下载 2.0.3 正式版 ZIP](https://github.com/addedf/codexhost-model-providers/releases/download/v2.0.3/model-providers.zip)** · [版本与校验文件](https://github.com/addedf/codexhost-model-providers/releases/tag/v2.0.3) · [从旧版升级](#从旧版升级) · [English](#english)

## 安装和使用

适用于 macOS 本机聊天。当前源码在 Apple Silicon、原版 [CodexHost](https://github.com/BytePioneer-AI/codex-host) 0.66.0、0.68.0、0.69.0 和 0.70.0、桌面应用 26.1218.102019 随附的 Codex CLI 上做了隔离测试。请先确认 CodexHost 增强模式可用。插件只需要一个 ZIP，无需单独安装 Python、npm 模块、代理或适配器。

1. 在 **CodexHost 设置 → 插件** 搜索「模型供应商」并安装。也可以通过 **导入插件** 选择 `model-providers.zip`，保持压缩包原样。确认插件已启用。GitHub 的 Source code 是开发源码。
2. 打开 **设置 → 插件页面 → 模型供应商 → 添加供应商**。输入名称、HTTPS 基础地址和自己的 API 密钥。基础地址通常以 `/v1` 结尾，具体以网关为准。
3. 点击 **获取模型**，勾选所需模型。也可以手动添加模型 ID。按需设置各模型的思考强度，打开「在模型列表中显示」并保存。
4. 在本机新聊天中展开完整模型列表，点击带有供应商名称的模型。可以先粘贴图片或输入文字，再选择模型。已选项目时沿用当前目录，未选项目时由 Codex 分配独立聊天目录。
5. 在新版插件中使用本地密钥网关新建聊天后，直接点选另一家托管网关的模型，或拖动滑块调整思考强度。切换会保留聊天 ID、标题、历史和输入框草稿，不会自动发送消息。**下一次发送时，新网关将收到 Codex 组装的当前上下文，可能包含此前的消息、图片和工具输出。请只在可信网关之间切换。**

插件只添加已开启显示且已勾选的模型。要在网关聊天里切回内置账号，在「模型供应商 → ChatGPT → 管理模型」中勾选需要的模型，开启「显示带 ChatGPT 标识的模型」并保存。关闭开关会保留勾选项。显示「仅原生」时，插件不添加带 ChatGPT 标识的选项。

输入框底部显示「模型 · 供应商」。菜单按当前聊天绑定的供应商和模型标记选中项，原生列表中的同名模型保留可见。未确认本机路由时，插件不会根据模型名猜测供应商。

在新聊天中选择外接模型时，插件通过桌面端保留草稿，不会自动发送。若桌面版本不支持交接或附件仍未就绪，原输入框会保留草稿。

空聊天暂时显示为「新聊天」。发送首条消息后，插件在本机从消息预览提取标题，保留手动改名和桌面端已生成的标题。如果打开前切换被打断，插件会重新检查刚创建的聊天，确认它仍为空闲、无消息且未改名后才归档。插件不会永久删除聊天。

![模型管理面板和思考强度选项，使用虚构数据](docs/settings.png)

## 从旧版升级

在插件中心刷新并点击「更新」，确认版本为 `2.0.3`。原位更新会保留供应商、密钥、模型选择和思考档位。如果已有聊天仍在使用旧模型目录，请在当前任务完成后完全退出并重开 CodexHost，再回到原聊天。历史用量记录保持原样。

在 CodexHost 0.66.0 手动重复导入同名 ZIP 可能提示安装状态已变化。如果没有更新入口，请等任务结束，普通卸载旧插件并保留数据，再导入新版 ZIP。隔离实测中供应商、密钥、模型选择和思考档位均保留。重新导入会自动启用插件，原先停用的用户可再次停用。

## 模型资料与上下文

本机连接通过需要认证的 `GET /v1/models` 向 Codex 补充已勾选的网关模型资料，包括显示名、输入类型和思考档位。内置 GPT 机型继续使用 CLI 自带资料。目录读取不向外部网关发请求。输入类型包含插件预设，具体支持情况取决于网关。

托管连接为 DeepSeek V4.1 Flash、GLM-5.3 Flash、GLM-5.4 启用 Codex 按需工具查找。Codex 只在需要时加载可延迟的工具说明。网关未声明窗口时，这三款按厂商标称的 100 万 token 配置，当前 CLI 预留 5%，有效窗口为 95 万。网关实际限制可能更低。

## 跨供应商续聊

新版网关聊天直接选择模型或拖动思考强度即可。首次使用时，插件注册非默认连接 `chdm_local_router`，仅监听本机回环地址，使用独立的本地认证。当前模型、供应商标识和网关地址指纹按聊天保存在 `~/.codex/model-provider-routes/`，同一目录下的 `local.key` 是本机连接密钥。插件按聊天和请求模型核对去向，再从原有密钥文件读取目标网关的密钥。转发服务不保存请求和回复正文。服务依赖启用的插件，禁用或卸载后这些聊天无法继续通过该连接发送消息。配置和本机密钥文件会保留。

**旧版聊天、内置账号和外部认证** 沿用原有连接。无法原地更换连接时，普通点击不会创建聊天或打开迁移弹窗。需要迁移时，在模型菜单中按住 Option（⌥）点击其他供应商的模型，主动打开以下流程。旧版曾经配对的聊天可选择返回。

1. 检查「上下文摘要」。插件在本机摘取最初的需求、最近几轮要求和最近一次回复，不复制完整记录、工具输出或图片。摘要可能包含对话中提到的敏感信息，请先删改。清空摘要即可创建空白聊天。
2. 如需重新总结，可点击「用原模型总结」。这会把原聊天上下文交给**原供应商**处理，可能计费。生成的摘要会替换编辑框内容，请再次核对。仅预览本地摘要不会调用模型。
3. 点击「创建并打开」。插件只带入你确认的摘要，等你在新聊天中发送消息后，目标模型才会收到摘要和新消息。首次发送前，侧栏可能暂时看不到新聊天。删除原聊天不会一并删除已带入的摘要。

## 兼容性与数据

- 网关需支持 **Responses API**。模型发现请求 `GET <基础地址>/models`，托管网关聊天由内置服务转发到 `POST <基础地址>/responses`。本机转发支持流式回复和上下文压缩，单次输入请求体上限为 64 MiB。只支持 Chat Completions 或厂商专有协议的服务需要自行提供兼容网关。列表可见仅表示模型已选中。
- 思考强度优先使用网关声明，其次使用部分 GPT、GLM、DeepSeek 和 Gemini 型号的预设。网关负责将 Responses 的强度参数转换为上游模型能识别的参数。支持的模型在「自动」下可从菜单调整，未识别的型号沿用默认行为。
- 本地后端与 TOML 解析器打包在 ZIP 内。插件通过 Codex 接口更新 `~/.codex/config.toml`，将密钥存到 `~/.codex/model-provider-keys/` 下的独立**明文**文件（目录权限 0700，文件 0600），由系统自带的 `/bin/cat` 读取。保管好该目录及备份。移除供应商或卸载插件后，本地密钥文件会保留。更换密钥后请新建聊天。
- 插件不附带账户、网关或密钥。只向可信的 HTTPS 端点填写密钥。模型发现拒绝跳转和不受信任的证书。若用环境变量认证，可手动添加模型 ID。
- 菜单集成使用 CodexHost 的本机连接和桌面端的内部界面及无项目聊天服务。桌面应用升级可能影响兼容性。SSH、云端、Worktree 创建、CH Web 和 Windows 均未纳入本次支持范围。请避免同时运行其他修改模型菜单的扩展。
- 如果看不到选项，先确认增强模式、插件状态和完整模型列表，再检查是否已勾选模型并保存。若提示切换未确认，请先核对当前聊天，不要直接发送敏感内容。可用一条不含隐私的消息对照自己网关的请求记录核实路由。

## English

This desktop extension adds provider-labelled choices to the existing model menu. It keeps the global provider unchanged. The current source is tested in isolation on Apple Silicon macOS with stock CodexHost 0.66.0, 0.68.0, 0.69.0 and 0.70.0. The settings panel is in Chinese.

1. Install **Model Providers** from the CodexHost plugin center, or download **model-providers.zip** from [Releases](https://github.com/addedf/codexhost-model-providers/releases). Import the ZIP in CodexHost Settings → Plugins, then enable it. No extra Python installation, proxy or adapter is required.
2. Open Model Providers, add a trusted HTTPS Responses API endpoint and your own key, fetch or enter model IDs, select models and save.
3. In a new local chat, open the full model list and click the row labelled with the provider. You can paste images or type before selecting a gateway model. Desktop carries over the draft without sending it. Codex allocates a separate directory when no project is selected.
4. Keys are stored in user-only plaintext files under `~/.codex/model-provider-keys/`. Codex reads them with the system command `/bin/cat`. Uninstalling leaves the keys and provider configuration on disk. Desktop markup and host APIs can change across versions.

The plugin adds only checked models from visible providers. Enabling labelled ChatGPT entries is optional. The composer shows the provider beside the model. The picker checks the matching provider and model once, keeping native entries visible. A new chat takes its title from the first message unless you or Desktop already set one.

Chats started with a plugin-managed key use a non-default local connection, `chdm_local_router`. Click another managed gateway model to change it in the same thread. **Your next request can share prior messages, images and tool output with that gateway.** Use only trusted providers. The bundled relay listens on loopback and stores its own local key and per-thread routing metadata under `~/.codex/model-provider-routes/`. Keep the plugin enabled to use these chats. Disabling or uninstalling leaves the local configuration and files in place.

The authenticated local `GET /v1/models` endpoint supplies metadata for selected gateway models without contacting a gateway. The CLI keeps its bundled GPT definitions. Actual input support depends on the gateway. Managed chats with DeepSeek V4.1 Flash, GLM-5.3 Flash and GLM-5.4 use deferred tool discovery. Without a declared gateway window, the plugin uses the advertised 1M tokens. The tested CLI reserves 5%, leaving 950,000 tokens. A gateway may impose a smaller limit.

Older direct connections, built-in accounts and externally managed credentials cannot switch providers in place. Option-click another provider to explicitly start a handoff.

**Starting a new chat with another provider.** Review the provider, model, gateway and editable local summary each time. Remove sensitive details or clear the summary to start fresh. The optional “用原模型总结” button sends the original context to the original provider for a summary and may incur charges. Confirm to open an independent chat in the same project. The target model receives the approved summary when you send your first message. Either chat can be deleted separately. Existing branches remain unchanged.

**Upgrading to 2.0.3.** Use Update in the plugin center to keep your providers, keys, checked models and reasoning settings. If existing chats still show old model metadata, reopen CodexHost after your current task finishes. If CodexHost 0.66.0 rejects a duplicate import, uninstall the old plugin without deleting its data and import the 2.0.3 ZIP. Reimporting enables the plugin.

## 开发与验证

开发环境建议使用 Node.js 24。以下命令仅供开发者运行。

```sh
npm ci --ignore-scripts
npm test
(cd dist && shasum -a 256 -c model-providers.zip.sha256)
```

在装有桌面应用的 macOS 上，指定原版 `@codexhost/cli-darwin-arm64`（0.66.0、0.68.0、0.69.0 或 0.70.0）的 `app` 目录。可通过 `CODEX_CLI` 覆盖宿主测试的 CLI 路径，界面测试可通过 `CHROMIUM_HEADLESS` 指定 Chromium 可执行文件。

```sh
export CODEXHOST_APP="$(npm root -g)/@codexhost/cli-darwin-arm64/app"
npm run test:host
npx playwright-core install chromium
npm run test:ui
python3 -I -B test/loopback.py
```

- 宿主测试在临时用户目录内导入发行 ZIP 并禁用 Python。HTTPS 测试单独验证原版工作进程拒绝未知证书，以及解包的后端使用一次性测试证书获取目录。测试不会向系统安装证书。
- Chromium 测试使用原版扩展加载器、设置页和模拟的聊天编辑器。已选项目和无项目的菜单点击都连接隔离的真实 Host 和 CLI，测试创建本地项目，核对恢复聊天后的项目 ID 和无项目工作区。桌面项目映射、目录分配、归属登记及导航使用模拟实现。测试还核对同名模型的供应商标记、唯一勾选，以及新聊天切换时仅图片和图文草稿的交接。手动摘要迁移使用模拟聊天，检查无项目切换时的目录和登记顺序。示例截图取自模拟数据的设置页。
- Python 只用于测试，提供两个临时本地网关，校验真实 CLI 的请求目的地、认证、思考强度、重启恢复、原模型总结和两条聊天的独立删除。测试覆盖五个模型的有效上下文窗口、按需工具查找和老聊天重启恢复。手动迁移时还检查首次发送只带入一份摘要。自动化测试没有覆盖日常桌面窗口和真实付费网关。首次使用建议用不含隐私的消息确认网关收到的模型和摘要。

GitHub Actions 在 Ubuntu 上构建并运行单元测试。macOS 宿主和界面测试需在 Mac 上单独运行。构建完成后，可在主分支手动生成未发布的 Release 草稿。正式版本需核对安装包、图标和 SHA-256，再按 [CodexHost 市场投稿说明](https://github.com/BytePioneer-AI/codexhost-extensions-registry#投稿上架) 操作。
