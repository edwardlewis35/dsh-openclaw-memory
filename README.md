# DeepSeek Harness 工作区记忆

`dsh-openclaw-memory` 为 DeepSeek Harness 0.4 提供本地 Markdown 记忆。你可以让所有工作区共享语言偏好，把项目规范和进度留在各自的工作区。新会话自动召回两处的相关笔记，无需部署检索服务。

**[下载 v1.3.0 安装包](https://github.com/edwardlewis35/dsh-openclaw-memory/releases/download/v1.3.0/dsh-openclaw-memory-1.3.0.tgz)** · [版本说明](https://github.com/edwardlewis35/dsh-openclaw-memory/releases/tag/v1.3.0) · [记忆管理截图](#记忆管理) · [命令示例](#先试一遍)

## 安装教程

适用于 DeepSeek Harness 0.4 系列。以下步骤在 Windows 桌面版随附的 `dsh 0.4.0-rc.2` 环境中验证。

### 通过插件页安装

1. 打开 [v1.3.0 发布页](https://github.com/edwardlewis35/dsh-openclaw-memory/releases/tag/v1.3.0)，在 **Assets** 下下载 **[dsh-openclaw-memory-1.3.0.tgz](https://github.com/edwardlewis35/dsh-openclaw-memory/releases/download/v1.3.0/dsh-openclaw-memory-1.3.0.tgz)**。保留原文件，无需解压。建议放在固定的本地目录，方便以后重新安装。
2. 打开 DeepSeek Harness，点击左侧 **插件**，再点击右上角 **添加插件**。在输入框粘贴 `file:` 加安装包的完整路径。例如文件保存在 `C:\DSH` 时，填写下面这一行。使用自己的实际路径，不加引号。

   ```text
   file:C:\DSH\dsh-openclaw-memory-1.3.0.tgz
   ```

3. 点击 **安装**，等界面显示 **已安装** 和 **版本 1.3.0**，再点击 **立即启用**。若界面尚未更新，请完全退出并重新打开 Harness。
4. 进入 **插件 → 已安装 → 工作区记忆 · OpenClaw Memory → 设置**。看到 **记忆管理** 和 **记忆设置** 两个选项卡后，就可以[新增第一条记忆](#记忆管理)了。在标准智能体会话中输入 `/memory` 也能检查记忆目录和读写状态。

**从旧版升级** 时，若插件页提示先卸载第三方插件，可先卸载旧版本，再按上面的步骤安装。笔记独立保存在 `DSH_HOME` 下，卸载插件会保留笔记，旧版的工作区记录也不会自动变成全局记录。

### Windows 离线安装

已经通过插件页安装的用户可以跳过这一步。首次使用请先启动一次桌面版完成初始化，然后完全退出。将下载的 `.tgz` 保存在固定目录，在该目录打开 PowerShell，执行以下命令。命令会校验安装包并调用桌面版自带的 CLI。

```powershell
$archive = (Resolve-Path -LiteralPath '.\dsh-openclaw-memory-1.3.0.tgz' -ErrorAction Stop).Path
$expected = '6ed3ea7b4ea785a67717ba238d8f36d0b6f489a2c6a1b81ea2487c370ccf57e5'
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) {
    throw 'SHA-256 mismatch. Download the v1.3.0 package again.'
}
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add "file:$archive" --offline
```

安装完成后重新打开桌面版。若找不到 `dsh.cmd`，请检查桌面版安装位置并调整 `$cli`。需要从源代码打包时，请参见[源码安装、配置和卸载](#源码安装配置和卸载)。

## 保存到哪里

| 范围 | 谁能看到 | 适合保存的内容 |
| --- | --- | --- |
| 当前工作区 | 同一工作目录的本地会话 | 项目规范、构建命令、调试进度 |
| 全局（所有工作区） | 共用同一个 `DSH_HOME` 的所有本地工作区 | 通用语言偏好、日期格式、跨项目约定 |

两个范围均支持用户偏好、长期记忆和日记。旧版本的记录继续保留在原工作区，升级不会自动共享。全局内容也可能随其他工作区的请求发送给当前模型，请勿放入项目机密。全局记忆保存在本机，不会自动同步到其他设备。

## 记忆管理

在 Harness 左侧选择 **插件 → 已安装 → 工作区记忆 · OpenClaw Memory → 设置**，默认进入 **记忆管理**。以下截图使用示例项目和测试笔记。

<img src="docs/screenshots/manager.png" alt="记忆管理页面，展示工作区和全局标签、分类筛选、搜索框及每条记忆的编辑与删除按钮" width="606">

1. 在顶部选择工作区，核对下方显示的目录。管理页优先使用所选工作区的当前本地会话目录，没有对应的活动会话时使用该工作区主目录。点击 **刷新** 可重新读取其他窗口保存的记忆。
2. 搜索框左侧可选 **全部范围**、**当前工作区** 或 **全局记忆**。全部范围只合并全局与上方所选工作区。每条旁边的标签标出来源。可按 **用户偏好**、**长期记忆** 或 **日记** 筛选，每页 12 条。搜索框匹配正文、触发词、时间和文件名（含日期），不区分英文大小写。用空格分隔多个关键词时，结果需同时包含所有词。
3. 点击 **新增记忆**，在 **保存到** 中选择 **当前工作区** 或 **全局（所有工作区）**，选择类型、填写正文，点击 **保存记忆**。新增默认保存到当前工作区，单独浏览全局记忆时默认选中全局。

   <img src="docs/screenshots/save-scope.png" alt="新增记忆表单，保存范围选中全局，类型为用户偏好，可填写触发词和重要度" width="606">

4. 点击 **编辑** 可修改单行正文和重要度，偏好与长期记忆还可设置触发词。在原范围编辑旧日记会保留日期和时间。切换保存范围时按钮会变成 **另存到全局** 或 **另存到当前工作区**。另存会保留原件，两个副本以后独立修改。日记副本写入今天的文件。若要取消共享，请核对本地副本后删除全局原件。
5. 点击 **删除** 后核对范围、正文、文件和行号，再点 **确认删除**。删除全局记录会影响所有工作区，删除无法撤销。编辑或删除时若文件被其他窗口更新，插件会拒绝提交。请先复制要保留的草稿，取消编辑，刷新并核对后再操作。

管理页直接读取已有 Markdown 文件，无需迁移。仅允许修改独立的单行列表项。手写段落、复杂格式和被遮盖的内容可能标记为 **仅查看**，请在原文件中维护。标题、注释及围栏代码块不作为单独记忆列出。页面通过 Harness 的所有者连接读取和写入，不调用模型，不将浏览和搜索结果写入对话。

## 图形设置

在 **记忆管理** 旁切换到 **记忆设置**，编辑后点击 **保存设置**。保存成功后，下次调用工具或处理消息时读取新值，无需再重启。**恢复默认** 会填回默认值，确认后再点 **保存设置**。

| 设置项 | 默认值 | 影响 |
| --- | --- | --- |
| 自动召回 | 开启 | 新会话自动带入长期记录和近两天的笔记。关闭后仍可主动搜索。 |
| 压缩前提醒 | 开启 | 接近上下文压缩时提醒模型保存要点。 |
| 只读模式 | 关闭 | 开启后禁止通过管理页、命令和模型工具写入、修订和删除。 |
| 召回字数上限 | 3600 字符 | 允许 512 至 12000 的整数。 |
| 日记权重半衰期 | 30 天 | 仅影响日记的检索排序。填 0 关闭衰减，保留原文。 |

这些设置同时作用于当前 Harness 配置的两个记忆范围。自动召回时两处共用字数上限，摘要注明来源，提示模型在同一事实发生冲突时以当前工作区为准。已进入会话的内容不会因关闭召回或删除笔记而从历史中消失。

## 先试一遍

打开一个工作目录，选择**标准智能体模式**，逐行输入下面的命令。

```text
/memory
/memory global user 默认使用中文，先给结论
/memory long 本项目使用 pnpm，提交前运行 pnpm test
/memory daily 已完成登录页，接下来检查移动端布局
/memory search 登录页
```

在**同一工作目录**新建标准智能体会话，问「上次登录页做到哪了？这个项目提交前跑什么命令？」。更换工作区并开启新会话后，中文偏好仍可召回，之前项目的命令和进展不会从记忆库带入。

也可以直接对模型说「请记住我偏好简短的中文回答」「把之前的偏好改为先给详细步骤」「忘掉刚才那条偏好」。自然语言由模型选择工具，是否落盘以工具结果为准。若要绕开模型直接操作，请使用 `/memory` 命令。

| 命令 | 作用 |
| --- | --- |
| `/memory` 或 `/memory status` | 显示实际目录、文件数、只读状态及用法 |
| `/memory user 内容` | 将一条偏好写入 USER.md |
| `/memory long 内容` | 将稳定的事实或决定写入 MEMORY.md |
| `/memory daily 内容` | 带本机时间追加到当天的日记 |
| `/memory global user 默认用中文` | 保存到所有本地工作区共享的 USER.md |
| `/memory search 关键词` | 检索当前工作区和全局，显示匹配结果和行号 |
| `/memory global search 关键词` | 只查全局记忆 |
| `/memory workspace search 关键词` | 只查当前工作区 |
| `/memory global get USER.md 1 20` | 读取全局偏好文件的前 20 行 |
| `/memory forget USER.md 默认使用中文，先给结论` | 按文件名与完整正文删除唯一匹配的列表项 |

在 `/memory` 后加 `global` 或 `workspace` 可指定范围。未指定时，搜索查询两处，其他命令使用当前工作区。单条写入为一行，最长 800 个字符。命令中的正文不包括列表前缀、自动生成的时间和注释。同一文件中重复正文返回「已存在」。多条匹配或找不到时，修订和删除均会停止。也可直接用编辑器修订 Markdown，在下一次召回或搜索时生效。

## 文件及召回

工作区目录位于 `%USERPROFILE%\.dsh\openclaw-memory\<工作目录名>-<路径摘要>\`，全局目录位于 `%USERPROFILE%\.dsh\openclaw-memory\global\`。设置了 `DSH_HOME` 时以该目录替代 `%USERPROFILE%\.dsh`。使用工作目录的规范化绝对路径区分工作区，Windows 下忽略大小写，同名不同路径分开。此目录独立于代码仓库和插件安装目录。同一 DSH_HOME 下不同配置使用相同工作路径时共享工作区记忆。改名或移动项目后，可用 `/memory` 查出新旧位置，按需迁移文本。两个范围的内部文件结构相同。

```text
USER.md
MEMORY.md
memory/
  YYYY-MM-DD.md
  其他笔记.md
```

- 新会话、成功压缩后或文件变动时，自动带入两份长期文件及今天、昨天的日记摘录。优先展示末尾的新记录。没有变化时不重复加入整份摘要。
- 询问「上次」「之前」「继续」「待办」等历史问题时，额外按关键词检索旧记录。长期记录可加触发词，命中时按重要度每个范围最多召回三条。可手写下面这样的列表项。

```markdown
- 新版本先跑集成测试，再生成变更说明。 <!-- trigger: 发布流程, release --> <!-- importance: 9 -->
```

- 检索按列表项或段落分块，长段落有重叠。英文按词、中文按相邻字对匹配，结合词频、词的区分度、短语匹配、重要度和日期排序。分数用于排序，不表示置信度。未接入向量语义检索。搜索不到同义词时可改用文件里的原词或手写触发词。
- 检测到接近 Harness 压缩阈值时，在常规对话中提醒模型保存必要的进度。若跨过预警窗口，成功压缩后补一次提醒。没有独立的后台总结任务，也不会把整个聊天或压缩摘要自动存入文件。重要事项可直接用命令保存。
- 文件使用 UTF-8。仅支持顶层两个约定文件与 `memory/` 中以文字或数字开头的单层 Markdown 文件。单文件最多 256 KiB，每次搜索在每个范围内最多扫描 512 个候选路径和 2 MiB 正文。超限或不可读项见结果中的 `skipped`。无持久索引，无需重建。长期大量日记宜定期整理归档。

## 提供给智能体的工具

所有工具都支持 `scope` 参数，可传 `workspace` 或 `global`。只有 `memory_search` 还支持 `all`，默认检索两处。其余操作默认使用 `workspace`。命中全局记录时，引用形如 `global/USER.md#L3`，读取原文应使用返回的 `scope` 和 `path`。工具指引要求模型仅在用户明确要求时修改全局记忆。需要精确控制保存范围时，请用管理页或命令。

| 工具 | 示例参数 |
| --- | --- |
| `memory_search` | `{"query":"登录页","maxResults":6,"minScore":0}` |
| `memory_get` | `{"path":"MEMORY.md","from":1,"lines":40}` |
| `memory_get` 全局 | `{"scope":"global","path":"USER.md","from":3,"lines":1}` |
| `memory_write` | `{"target":"user","content":"偏好中文","trigger":"写报告,报告格式","importance":8}` |
| `memory_write` 修订 | `{"target":"user","replace":"偏好中文","content":"默认中英双语"}` |
| `memory_forget` | `{"path":"USER.md","content":"默认中英双语"}` |
| `memory_status` | `{}` |

`memory_get` 的行号从 1 开始，每次最多 200 行、12000 字符。文件不存在返回空文本。搜索默认返回 6 条，最多 20 条，引用形如 `MEMORY.md#L3-L4`。通过工具修订时要再次传入想保留的触发词和重要度。日记默认只向今天追加，更早的笔记可在管理页中按日期搜索并编辑。

## 隐私与限制

- 仅在本地工作区主会话使用。子代理和已选择远程执行主机的会话不能直接使用插件。只读或计划模式下不允许写入。若预设对工具设有白名单（例如本机版本的纯聊天模式），自动召回和模型工具可能不可用。建议用标准智能体模式。
- 笔记明文保存在本机。自动带入的摘录、搜索结果和工具参数可能进入 Harness 会话记录及当前模型请求。命令本身不调用模型，命令结果仍可能写进 Harness 日志。遗忘操作只移除指定笔记，不会删除聊天历史、其他副本或备份。
- 拦截一些常见凭据格式，读取时遮盖已识别的敏感行。规则可能漏报或误报，勿存密钥或密码。历史内容被标为参考资料。请只放入自己信任的笔记，尤其是从其他应用导入时。
- 写入先加工作区锁，使用同目录临时文件替换，拒绝路径穿越、联接及硬链接。若异常退出后持续提示写入忙，请先确认所有写入进程已退出，再检查该记忆目录下的 `.write.lock`。

## 源码安装、配置和卸载

如需从源码安装，请下载并解压 [v1.3.0 源码](https://github.com/edwardlewis35/dsh-openclaw-memory/archive/refs/tags/v1.3.0.zip)，在包含 `install.ps1` 的目录打开 PowerShell 7。完全退出桌面端后，选择下方对应的命令。脚本使用桌面自带运行时，备份插件清单和锁文件，优先使用上级目录的同版本 tgz，缺少时由本地源码打包。脚本不会重启应用。

```powershell
# 安装或更新
pwsh -File .\install.ps1
```

```powershell
# 卸载
pwsh -File .\install.ps1 -Uninstall
```

使用安装脚本时，安装包副本保存在 DSH_HOME 下的 `plugin-sources`，配置备份位于 `plugin-backups/dsh-openclaw-memory/`。卸载保留记忆文件。若要只在其他配置安装，使用对应环境的命令，例如 `dsh plugin --profile web add "file:/absolute/path/dsh-openclaw-memory-1.3.0.tgz"`。

推荐使用图形设置。若需要直接编辑文件，可将以下条目合并进对应 profile 的 `cordis.patch.yml` 顶层数组。已有相同 id 时只更新对应字段，保留其他内容。若文件仅为 `[]`，可用下面的数组替代。刷新配置或重启后生效。

```yaml
- id: openclaw-memory
  config:
    autoRecall: true
    flushReminder: true
    contextChars: 3600
    halfLifeDays: 30
    readOnly: false
```

若要完全停用，在插件页停用或卸载插件。

## 验证与开发

- 在源码目录运行 `node --test`，使用 Node.js 22.12 以上版本，无需 npm install。
- Windows 桌面版已安装且有 PowerShell 7 时，可运行 `pwsh -File .\checks\smoke.ps1`，在临时目录启动真实 headless Harness，使用离线测试模型在两个目录跑五次独立会话。依次验证工作区写入、自动召回与搜索、全局写入、第二个工作区写入和跨目录隔离。最后成功输出 `GLOBAL_RECALL_ISOLATION_OK`。可用 `-Archive` 指定包。临时测试目录路径随结果输出。
- 实现参考 [OpenClaw 记忆概览](https://docs.openclaw.ai/concepts/memory)、[记忆架构](https://docs.openclaw.ai/concepts/memory-architecture)、[记忆检索](https://docs.openclaw.ai/concepts/memory-search) 与 [DeepSeek Harness 插件发布文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)。这是独立实现的第三方插件。
