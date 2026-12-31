# 模型供应商 · Model Providers

给 CodexHost 桌面端的模型列表增加带供应商名称的选项。同一个模型可以同时出现在多个网关下，例如 `model-pro · Studio` 和 `model-pro · Lab`。选择某个模型只影响对应的聊天，保留 Codex 的全局默认供应商。

**[下载 2.0.1 正式版 ZIP](https://github.com/addedf/codexhost-model-providers/releases/download/v2.0.1/model-providers.zip)** · [版本与校验文件](https://github.com/addedf/codexhost-model-providers/releases/tag/v2.0.1) · [从预览版升级](#从预览版升级) · [English](#english)

## 源码变更

插件只添加已开启显示且已勾选的模型。要在网关聊天里切回内置账号，在「模型供应商 → ChatGPT → 管理模型」中勾选需要的模型，开启「显示带 ChatGPT 标识的模型」并保存。关闭开关会保留勾选项。显示「仅原生」时，插件不添加带 ChatGPT 标识的选项，Codex 原生菜单保持不变。

空聊天暂时显示为「新聊天」。发送首条消息后，插件在本机从消息预览提取标题，保留手动改名和桌面端已生成的标题。如果打开前切换被打断，插件会重新检查刚创建的聊天，确认它仍为空闲、无消息且未改名后才归档。插件不会永久删除聊天。

## 安装和使用

适用于 macOS 本机项目。测试组合为 Apple Silicon、原版 [CodexHost](https://github.com/BytePioneer-AI/codex-host) 0.66.0、桌面应用 26.1218.102019 随附的 Codex CLI。请先确认 CodexHost 增强模式可用。插件只需要一个 ZIP，无需单独安装 Python、npm 模块、代理或适配器。

1. 在 **CodexHost 设置 → 插件 → 导入插件** 选择 `model-providers.zip`，保持压缩包原样。确认插件已启用。GitHub 的 Source code 是开发源码。
2. 打开 **设置 → 插件页面 → 模型供应商 → 添加供应商**。输入名称、HTTPS 基础地址和自己的 API 密钥。基础地址通常以 `/v1` 结尾，具体以网关为准。
3. 点击 **获取模型**，勾选所需模型。也可以手动添加模型 ID。按需设置各模型的思考强度，打开「在模型列表中显示」并保存。
4. 回到本机空白聊天，先选择项目，再展开模型菜单里的完整模型列表。点击带有供应商名称的那一行，等新聊天打开后再输入消息。只打开供应商的显示开关会增加选项，默认账号保持不变。
5. 在已有聊天中，同一家供应商可以直接换模型。跨供应商时，每次都会先显示当前供应商、目标模型和适用的网关地址。确认后会在同一项目中打开**独立的新聊天**。两条聊天可以分别删除。

![模型管理面板和思考强度选项，使用虚构数据](docs/settings.png)

## 从预览版升级

GitHub 预览版 `v2.0.0-rc.1` 在插件中心显示为 `2.0.0`。升级后请核对版本为 `2.0.1`。新版跨供应商续聊会创建独立聊天，旧分支的历史和删除顺序保持不变。

优先使用插件中心的「更新」。在 CodexHost 0.66.0 手动重复导入同名 ZIP 可能提示安装状态已变化。如果没有更新入口，请等任务结束，普通卸载旧插件并保留数据，再导入新版 ZIP。隔离实测中供应商、密钥、模型选择和思考档位均保留。重新导入会自动启用插件，原先停用的用户可再次停用。

## 跨供应商续聊

1. 检查「上下文摘要」。插件在本机摘取最初的需求、最近几轮要求和最近一次回复，不复制完整记录、工具输出或图片。摘要可能包含对话中提到的敏感信息，请先删改。清空摘要即可创建空白聊天。
2. 如需重新总结，可点击「用原模型总结」。这会把原聊天上下文交给**原供应商**处理，可能计费。生成的摘要会替换编辑框内容，请再次核对。仅预览本地摘要不会调用模型。
3. 点击「创建并打开」。插件只带入你确认的摘要，等你在新聊天中发送消息后，目标模型才会收到摘要和新消息。首次发送前，侧栏可能暂时看不到新聊天。删除原聊天不会一并删除已带入的摘要。

## 兼容性与数据

- 网关需支持 **Responses API**。模型发现请求 `GET <基础地址>/models`，聊天由 Codex CLI 请求 `POST <基础地址>/responses`。只支持 Chat Completions 或厂商专有协议的服务需要自行提供兼容网关。列表可见仅表示模型已选中。
- 思考强度优先使用网关声明，其次使用部分 GPT、GLM、DeepSeek 和 Gemini 型号的预设。网关负责将 Responses 的强度参数转换为上游模型能识别的参数。支持的模型在「自动」下可从菜单调整，未识别的型号沿用默认行为。
- 本地后端与 TOML 解析器打包在 ZIP 内。插件通过 Codex 接口更新 `~/.codex/config.toml`，将密钥存到 `~/.codex/model-provider-keys/` 下的独立**明文**文件（目录权限 0700，文件 0600），由系统自带的 `/bin/cat` 读取。保管好该目录及备份。移除供应商或卸载插件后，本地密钥文件会保留。更换密钥后请新建聊天。
- 插件不附带账户、网关或密钥。只向可信的 HTTPS 端点填写密钥。模型发现拒绝跳转和不受信任的证书。若用环境变量认证，可手动添加模型 ID。
- 菜单集成使用 CodexHost 的本机连接和桌面端的内部界面结构。桌面应用升级可能影响兼容性。SSH、云端、Worktree 创建、无项目草稿、CH Web 和 Windows 均未纳入本次支持范围。请避免同时运行其他修改模型菜单的扩展。
- 如果看不到选项，先确认增强模式、插件状态、完整模型列表和当前项目，再检查是否已勾选模型并保存。若提示切换未确认，请先核对当前聊天，不要直接发送敏感内容。可用一条不含隐私的消息对照自己网关的请求记录核实路由。

## English

This desktop extension adds provider-labelled choices to the existing model menu. It keeps the global provider unchanged. The current test target is a local project on Apple Silicon macOS with stock CodexHost 0.66.0. The settings panel is in Chinese.

1. Download **model-providers.zip** from [Releases](https://github.com/addedf/codexhost-model-providers/releases). Import the ZIP in CodexHost Settings → Plugins, then enable it. No extra Python installation, proxy or adapter is required.
2. Open Model Providers, add a trusted HTTPS Responses API endpoint and your own key, fetch or enter model IDs, select models and save.
3. Choose a local project in an empty chat. Open the full model list and click the row labelled with the provider. Wait for the chat to open before typing.
4. Keys are stored in user-only plaintext files under `~/.codex/model-provider-keys/`. Codex reads them with the system command `/bin/cat`. Uninstalling leaves the keys and provider configuration on disk. Desktop markup and host APIs can change across versions.

**Switching providers.** Review the provider, model, gateway and editable local summary each time. Remove sensitive details or clear the summary to start fresh. The optional “用原模型总结” button sends the original context to the original provider for a summary and may incur charges. Confirm to open an independent chat in the same project. The target model receives the approved summary when you send your first message. Either chat can be deleted separately. Existing branches remain unchanged.

**Upgrading from the preview.** The preview appears as 2.0.0. Use Update if available. If CodexHost 0.66.0 rejects a duplicate import, wait for tasks to finish, uninstall the old plugin without deleting its data and import the 2.0.1 ZIP. Reimporting enables the plugin.

## 开发与验证

开发环境建议使用 Node.js 24。以下命令仅供开发者运行。

```sh
npm ci --ignore-scripts
npm test
(cd dist && shasum -a 256 -c model-providers.zip.sha256)
```

在装有桌面应用的 macOS 上，指定原版 `@codexhost/cli-darwin-arm64@0.66.0` 的 `app` 目录。可通过 `CODEX_CLI` 覆盖宿主测试的 CLI 路径，界面测试可通过 `CHROMIUM_HEADLESS` 指定 Chromium 可执行文件。

```sh
export CODEXHOST_APP="$(npm root -g)/@codexhost/cli-darwin-arm64/app"
npm run test:host
npx playwright-core install chromium
npm run test:ui
python3 -I -B test/loopback.py
```

- 宿主测试在临时用户目录内导入发行 ZIP 并禁用 Python。HTTPS 测试单独验证原版工作进程拒绝未知证书，以及解包的后端使用一次性测试证书获取目录。测试不会向系统安装证书。
- Chromium 测试使用原版扩展加载器、设置页和模拟的聊天编辑器。空白聊天的菜单点击连接隔离的真实 Host 和 CLI，跨供应商弹窗使用模拟聊天，导航由测试替身记录。示例截图取自模拟数据的设置页。
- Python 只用于测试，提供两个临时本地网关，校验真实 CLI 的请求目的地、认证、思考强度、重启恢复、原模型总结和两条聊天的独立删除。测试检查首次发送时带入一份摘要且未复制原消息。自动化测试没有覆盖日常桌面窗口和真实付费网关。首次使用建议用不含隐私的消息确认网关收到的模型和摘要。

GitHub Actions 在提交时构建并测试，可在主分支手动生成未发布的 Release 草稿。正式版本需核对安装包、图标和 SHA-256，再按 [CodexHost 市场投稿说明](https://github.com/BytePioneer-AI/codexhost-extensions-registry#投稿上架) 操作。
