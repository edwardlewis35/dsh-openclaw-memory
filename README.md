# DeepSeek Harness 工作区记忆

`dsh-openclaw-memory` 1.1.0 是面向 DeepSeek Harness 0.4 的原生 Cordis 插件。用本地 Markdown 延续同一工作目录的工作。插件使用 Harness 提供的界面与配置模块，无需额外部署检索服务。

## 图形设置

在 Harness 左侧选择 **插件 → 已安装 → 工作区记忆 · OpenClaw Memory → 设置**。编辑后点击 **保存设置**。保存成功后，下次调用工具或处理消息时读取新值，无需再重启。**恢复默认** 会填回默认值，确认后再点 **保存设置**。首次安装或升级插件代码后，如果列表尚未更新，请在方便时完全退出并重新打开应用。

| 设置项 | 默认值 | 影响 |
| --- | --- | --- |
| 自动召回 | 开启 | 新会话自动带入长期记录和近两天的笔记。关闭后仍可主动搜索。 |
| 压缩前提醒 | 开启 | 接近上下文压缩时提醒模型保存要点。 |
| 只读模式 | 关闭 | 开启后禁止通过命令和模型工具写入、修订和删除。 |
| 召回字数上限 | 3600 字符 | 允许 512 至 12000 的整数。 |
| 日记权重半衰期 | 30 天 | 仅影响日记的检索排序。填 0 关闭衰减，保留原文。 |

这些设置适用于当前 Harness 配置下的所有工作区，笔记依旧按工作目录分开。正在进行的会话已经接收的内容不会因关闭召回而从历史中消失。

## 先试一遍

安装后在方便时完全退出并重新打开 DeepSeek Harness，选择**标准智能体模式**。打开一个工作目录，逐行输入下面的命令。

```text
/memory
/memory user 默认使用中文，先给结论
/memory long 本项目使用 pnpm，提交前运行 pnpm test
/memory daily 已完成登录页，接下来检查移动端布局
/memory search 登录页
```

在**同一工作目录**新建标准智能体会话，问「上次登录页做到哪了？这个项目提交前跑什么命令？」。更换目录后相同问题应查不到之前的记录。

也可以直接对模型说「请记住我偏好简短的中文回答」「把之前的偏好改为先给详细步骤」「忘掉刚才那条偏好」。自然语言由模型选择工具，是否落盘以工具结果为准。若要绕开模型直接操作，请使用 `/memory` 命令。

| 命令 | 作用 |
| --- | --- |
| `/memory` 或 `/memory status` | 显示实际目录、文件数、只读状态及用法 |
| `/memory user 内容` | 将一条偏好写入 USER.md |
| `/memory long 内容` | 将稳定的事实或决定写入 MEMORY.md |
| `/memory daily 内容` | 带本机时间追加到当天的日记 |
| `/memory search 关键词` | 直接查看匹配结果和行号 |
| `/memory forget USER.md 默认使用中文，先给结论` | 按文件名与完整正文删除唯一匹配的列表项 |

单条写入为一行，最长 800 个字符。命令中的正文不包括列表前缀、自动生成的时间和注释。重复正文返回「已存在」。多条匹配或找不到时，修订和删除均会停止。也可直接用编辑器修订 Markdown，在下一次召回或搜索时生效。

## 文件及召回

默认目录位于 `%USERPROFILE%\.dsh\openclaw-memory\<工作目录名>-<路径摘要>\`。设置了 `DSH_HOME` 时以该目录为起点。使用工作目录的规范化绝对路径区分工作区，Windows 下忽略大小写，同名不同路径分开。此目录独立于代码仓库和插件安装目录。同一 DSH_HOME 下不同配置使用相同工作路径时共享记忆。改名或移动项目后，可用 `/memory` 查出新旧位置，按需迁移文本。

```text
USER.md
MEMORY.md
memory/
  YYYY-MM-DD.md
  其他笔记.md
```

- 新会话、成功压缩后或文件变动时，自动带入两份长期文件及今天、昨天的日记摘录。优先展示末尾的新记录。没有变化时不重复加入整份摘要。
- 询问「上次」「之前」「继续」「待办」等历史问题时，额外按关键词检索旧记录。长期记录可加触发词，命中时按重要度最多召回三条。可手写下面这样的列表项。

```markdown
- 新版本先跑集成测试，再生成变更说明。 <!-- trigger: 发布流程, release --> <!-- importance: 9 -->
```

- 检索按列表项或段落分块，长段落有重叠。英文按词、中文按相邻字对匹配，结合词频、词的区分度、短语匹配、重要度和日期排序。分数用于排序，不表示置信度。未接入向量语义检索。搜索不到同义词时可改用文件里的原词或手写触发词。
- 检测到接近 Harness 压缩阈值时，在常规对话中提醒模型保存必要的进度。若跨过预警窗口，成功压缩后补一次提醒。没有独立的后台总结任务，也不会把整个聊天或压缩摘要自动存入文件。重要事项可直接用命令保存。
- 文件使用 UTF-8。仅支持顶层两个约定文件与 `memory/` 中以文字或数字开头的单层 Markdown 文件。单文件最多 256 KiB，单次搜索最多扫描 512 个候选路径和 2 MiB 正文。超限或不可读项见结果中的 `skipped`。无持久索引，无需重建。长期大量日记宜定期整理归档。

## 提供给智能体的工具

| 工具 | 示例参数 |
| --- | --- |
| `memory_search` | `{"query":"登录页","maxResults":6,"minScore":0}` |
| `memory_get` | `{"path":"MEMORY.md","from":1,"lines":40}` |
| `memory_write` | `{"target":"user","content":"偏好中文","trigger":"写报告,报告格式","importance":8}` |
| `memory_write` 修订 | `{"target":"user","replace":"偏好中文","content":"默认中英双语"}` |
| `memory_forget` | `{"path":"USER.md","content":"默认中英双语"}` |
| `memory_status` | `{}` |

`memory_get` 的行号从 1 开始，每次最多 200 行、12000 字符。文件不存在返回空文本。搜索默认返回 6 条，最多 20 条，引用形如 `MEMORY.md#L3-L4`。修订时要再次传入想保留的触发词和重要度。日记默认只向今天追加，想修订更早的笔记可直接编辑文件。

## 隐私与限制

- 仅在本地工作区主会话使用。子代理和已选择远程执行主机的会话不能直接使用插件。只读或计划模式下不允许写入。若预设对工具设有白名单（例如本机版本的纯聊天模式），自动召回和模型工具可能不可用。建议用标准智能体模式。
- 笔记明文保存在本机。自动带入的摘录、搜索结果和工具参数可能进入 Harness 会话记录及当前模型请求。命令本身不调用模型，命令结果仍可能写进 Harness 日志。遗忘操作只移除指定笔记，不会删除聊天历史、其他副本或备份。
- 拦截一些常见凭据格式，读取时遮盖已识别的敏感行。规则可能漏报或误报，勿存密钥或密码。历史内容被标为参考资料。请只放入自己信任的笔记，尤其是从其他应用导入时。
- 写入先加工作区锁，使用同目录临时文件替换，拒绝路径穿越、联接及硬链接。若异常退出后持续提示写入忙，请先确认所有写入进程已退出，再检查该记忆目录下的 `.write.lock`。

## 安装、配置和卸载

在 Windows 上已用随 DeepSeek Harness Desktop 提供的 `dsh 0.4.0-rc.2` 验证。已安装时不需要重复运行。手动安装前建议先退出桌面端。源码目录中的脚本使用桌面自带运行时，备份插件清单和锁文件，优先使用上级目录的同版本 tgz，缺少时由本地源码打包。脚本不会重启应用。

```powershell
pwsh -File .\install.ps1
pwsh -File .\install.ps1 -Uninstall
```

上面两行为独立操作，分别用于安装和卸载。安装包副本保存在 DSH_HOME 下的 `plugin-sources`，配置备份位于 `plugin-backups/dsh-openclaw-memory/`。卸载保留记忆文件。若要只在其他配置安装，使用对应环境的命令，例如 `dsh plugin --profile web add "file:/absolute/path/dsh-openclaw-memory-1.1.0.tgz"`。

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
- Windows 桌面版已安装且有 PowerShell 7 时，可运行 `pwsh -File .\checks\smoke.ps1`，在临时目录启动真实 headless Harness，使用离线测试模型跑两次独立会话，先保存再自动召回和搜索。成功输出 `WRITE_OK` 与 `RECALL_SEARCH_OK`。可用 `-Archive` 指定包。临时测试目录路径随结果输出。
- 实现参考 [OpenClaw 记忆概览](https://docs.openclaw.ai/concepts/memory)、[记忆架构](https://docs.openclaw.ai/concepts/memory-architecture)、[记忆检索](https://docs.openclaw.ai/concepts/memory-search) 与 [DeepSeek Harness 插件发布文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.zh.md)。这是独立实现的第三方插件。
