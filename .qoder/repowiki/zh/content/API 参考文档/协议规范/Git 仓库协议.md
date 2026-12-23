# Git 仓库协议

<cite>
**本文引用的文件**   
- [git_forge_v1.proto](file://protocols/cursor/git_forge_v1.proto)
- [remote_git.rs](file://crates/semble-core/src/source/remote_git.rs)
- [source mod.rs](file://crates/semble-core/src/source/mod.rs)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构总览](#架构总览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)

## 简介
本技术规范基于 Protocol Buffers 定义，系统化描述 Git 仓库操作接口，覆盖分支管理、提交历史、合并冲突、远程同步等核心能力，并说明仓库状态跟踪、变更检测、增量同步等高级特性。文档同时给出权限与安全建议、性能优化策略，以及服务集成与排障要点。

## 项目结构
Git 仓库协议以 protobuf 定义为中心，位于 protocols/cursor 目录下；仓库获取与安全检查由 Rust 模块提供，位于 crates/semble-core/src/source 下。

```mermaid
graph TB
A["协议定义<br/>git_forge_v1.proto"] --> B["客户端/服务端实现"]
C["远程仓库获取<br/>remote_git.rs"] --> D["本地缓存与校验"]
E["源码发现与安全<br/>source/mod.rs"] --> C
```

**图表来源**
- [git_forge_v1.proto:1-930](file://protocols/cursor/git_forge_v1.proto#L1-L930)
- [remote_git.rs:1-76](file://crates/semble-core/src/source/remote_git.rs#L1-L76)
- [source mod.rs:1-9](file://crates/semble-core/src/source/mod.rs#L1-L9)

**章节来源**
- [git_forge_v1.proto:1-930](file://protocols/cursor/git_forge_v1.proto#L1-L930)
- [remote_git.rs:1-76](file://crates/semble-core/src/source/remote_git.rs#L1-L76)
- [source mod.rs:1-9](file://crates/semble-core/src/source/mod.rs#L1-L9)

## 核心组件
- 包与消息命名空间：git_forge.v1
- 仓库标识：repo_uuid
- 引用与提交：ref、branch、tag、commit、tree、blob
- 内容访问：文件/目录内容、树遍历、模糊路径、grep
- 差异与历史：diff、blame、文件历史、提交范围比较
- 分支与合并：创建/删除分支、快进、合并预检、计算/创建合并提交、revert、rebase 栈
- 批量与分页：批量获取 blob oid、批量获取内容、分页游标
- 元数据：签名、统计信息、生成标记

**章节来源**
- [git_forge_v1.proto:1-930](file://protocols/cursor/git_forge_v1.proto#L1-L930)

## 架构总览
协议层通过统一的请求/响应消息组织 Git 操作，上层服务可据此实现仓库管理、代码浏览、差异对比、合并工作流等功能。

```mermaid
sequenceDiagram
participant Client as "调用方"
participant API as "Git Forge 服务"
participant Repo as "仓库存储"
participant Index as "索引/缓存"
Client->>API : "GetRepoContent / BatchGetRepoContent"
API->>Repo : "解析 ref/revision 到 commit/tree"
Repo-->>API : "Tree/Blob 对象"
API->>Index : "按需构建/读取缓存"
Index-->>API : "命中或未命中"
API-->>Client : "FileContent/DirectoryContent + resolved_commit_sha"
```

[此图为概念性流程示意，不直接映射具体源文件]

## 详细组件分析

### 仓库与引用
- 仓库创建与通知：CreateRepoRequest/Response、NotifyRepoPushedRequest/Response
- 默认分支：GetDefaultBranchRequest/Response
- 引用列表与搜索：ListRefsRequest/Response、SearchRefsRequest/Response、RefInfo
- 路径解析：ResolveRefPathRequest/Response、PathIdentifier

用途：统一仓库身份与引用定位，支持按名称过滤、前缀匹配、分页与精确匹配返回。

**章节来源**
- [git_forge_v1.proto:279-286](file://protocols/cursor/git_forge_v1.proto#L279-L286)
- [git_forge_v1.proto:747-754](file://protocols/cursor/git_forge_v1.proto#L747-L754)
- [git_forge_v1.proto:456-464](file://protocols/cursor/git_forge_v1.proto#L456-L464)
- [git_forge_v1.proto:708-723](file://protocols/cursor/git_forge_v1.proto#L708-L723)
- [git_forge_v1.proto:867-879](file://protocols/cursor/git_forge_v1.proto#L867-L879)
- [git_forge_v1.proto:855-865](file://protocols/cursor/git_forge_v1.proto#L855-L865)
- [git_forge_v1.proto:756-760](file://protocols/cursor/git_forge_v1.proto#L756-L760)

### 内容访问与树遍历
- 单条内容：GetRepoContentRequest/Response（支持 PathIdentifier 或 ref_and_path）
- 批量内容：BatchGetRepoContentRequest/Response（支持 max_file_size）
- 树与条目：GetTreeRequest/Response、Tree、TreeEntry
- 详情与类型：GetRepoContentDetailsRequest/Response、RepoContentDetails
- 模糊路径：GetFuzzyPathsRequest/Response
- 路径列表：ListTreePathsRequest/Response

用途：高效枚举与读取仓库内容，支持大小限制、递归与非递归、模糊查询与分页。

**章节来源**
- [git_forge_v1.proto:553-571](file://protocols/cursor/git_forge_v1.proto#L553-L571)
- [git_forge_v1.proto:37-49](file://protocols/cursor/git_forge_v1.proto#L37-L49)
- [git_forge_v1.proto:596-606](file://protocols/cursor/git_forge_v1.proto#L596-L606)
- [git_forge_v1.proto:540-551](file://protocols/cursor/git_forge_v1.proto#L540-L551)
- [git_forge_v1.proto:504-516](file://protocols/cursor/git_forge_v1.proto#L504-L516)
- [git_forge_v1.proto:725-738](file://protocols/cursor/git_forge_v1.proto#L725-L738)

### 提交与差异
- 提交元数据：Commit、CommitMetadata、ShortCommit、Signature
- 提交列表：ListCommitsRequest/Response、ListCommitsInRangeRequest/Response
- 提交差异：GetCommitDiffRequest/Response、CommitDiffChunk/Header/Stats、DiffEntry
- 拉取请求差异：GetPullRequestDiffRequest/Response、PullRequestDiffChunk
- 提交比较：CompareCommitsRequest/Response、CompareCommitsStatus

用途：遍历提交、查看差异、统计变更、比较分支关系（ahead/behind/diverged）。

**章节来源**
- [git_forge_v1.proto:114-123](file://protocols/cursor/git_forge_v1.proto#L114-L123)
- [git_forge_v1.proto:175-181](file://protocols/cursor/git_forge_v1.proto#L175-L181)
- [git_forge_v1.proto:881-888](file://protocols/cursor/git_forge_v1.proto#L881-L888)
- [git_forge_v1.proto:678-691](file://protocols/cursor/git_forge_v1.proto#L678-L691)
- [git_forge_v1.proto:659-676](file://protocols/cursor/git_forge_v1.proto#L659-L676)
- [git_forge_v1.proto:434-443](file://protocols/cursor/git_forge_v1.proto#L434-L443)
- [git_forge_v1.proto:125-146](file://protocols/cursor/git_forge_v1.proto#L125-L146)
- [git_forge_v1.proto:333-345](file://protocols/cursor/git_forge_v1.proto#L333-L345)
- [git_forge_v1.proto:528-538](file://protocols/cursor/git_forge_v1.proto#L528-L538)
- [git_forge_v1.proto:183-207](file://protocols/cursor/git_forge_v1.proto#L183-L207)

### Blame 与文件历史
- 行级 blame：GetBlameRequest/Response、BlameChunk、BlameLineRange
- 树级 blame：GetTreeBlameRequest/Response、TreeEntryBlame
- 文件历史：GetFileHistoryRequest/Response、FileHistoryCommitEntry
- 带统计的文件历史：GetFileHistoryWithDiffStatsRequest/Response、FileHistoryWithDiffStatsChunk

用途：追踪代码行归属、展示文件演进历史与变更统计，支持分页与扫描截断提示。

**章节来源**
- [git_forge_v1.proto:416-421](file://protocols/cursor/git_forge_v1.proto#L416-L421)
- [git_forge_v1.proto:61-72](file://protocols/cursor/git_forge_v1.proto#L61-L72)
- [git_forge_v1.proto:584-594](file://protocols/cursor/git_forge_v1.proto#L584-L594)
- [git_forge_v1.proto:473-484](file://protocols/cursor/git_forge_v1.proto#L473-L484)
- [git_forge_v1.proto:385-390](file://protocols/cursor/git_forge_v1.proto#L385-L390)
- [git_forge_v1.proto:486-502](file://protocols/cursor/git_forge_v1.proto#L486-L502)
- [git_forge_v1.proto:392-398](file://protocols/cursor/git_forge_v1.proto#L392-L398)

### 分支管理与合并
- 创建/删除分支：CreateBranchRequest/Response、DeleteBranchesRequest/Response、BranchDeletion
- 快进更新：FastForwardRefRequest/Response
- 合并预检：CanMergeRequest/Response、PrepareChangeMergeRequest/Response
- 计算/创建合并提交：ComputeMergeCommitRequest/Response、CreateMergeCommitRequest/Response
- Revert：CreateRevertBranchRequest/Response、CreateRevertBranchConflict/Success
- Rebase 栈：RebaseStackRequest/Response、RebaseStackBranch/Update/Conflict/Success
- 合并模式：MergeMode（merge commit/squash）

用途：安全地推进分支、预检冲突、生成合并提交、回退与变基堆叠。

**章节来源**
- [git_forge_v1.proto:226-238](file://protocols/cursor/git_forge_v1.proto#L226-L238)
- [git_forge_v1.proto:319-331](file://protocols/cursor/git_forge_v1.proto#L319-L331)
- [git_forge_v1.proto:81-85](file://protocols/cursor/git_forge_v1.proto#L81-L85)
- [git_forge_v1.proto:361-375](file://protocols/cursor/git_forge_v1.proto#L361-L375)
- [git_forge_v1.proto:87-102](file://protocols/cursor/git_forge_v1.proto#L87-L102)
- [git_forge_v1.proto:762-779](file://protocols/cursor/git_forge_v1.proto#L762-L779)
- [git_forge_v1.proto:209-224](file://protocols/cursor/git_forge_v1.proto#L209-L224)
- [git_forge_v1.proto:259-277](file://protocols/cursor/git_forge_v1.proto#L259-L277)
- [git_forge_v1.proto:288-317](file://protocols/cursor/git_forge_v1.proto#L288-L317)
- [git_forge_v1.proto:807-828](file://protocols/cursor/git_forge_v1.proto#L807-L828)
- [git_forge_v1.proto:740-745](file://protocols/cursor/git_forge_v1.proto#L740-L745)

### 批量与分页
- Blob OID 批量：BatchGetBlobOidsRequest/Response、BlobOidResult
- 提交元数据批量：BatchGetCommitMetadataRequest/Response、BatchGetCommitMetadataResult
- 内容批量：BatchGetRepoContentRequest/Response、BatchRepoContentResult
- 分页：page/page_cursor/next_page_token/has_more/next_cursor

用途：减少往返次数、控制单次负载、稳定迭代大结果集。

**章节来源**
- [git_forge_v1.proto:7-18](file://protocols/cursor/git_forge_v1.proto#L7-L18)
- [git_forge_v1.proto:20-35](file://protocols/cursor/git_forge_v1.proto#L20-L35)
- [git_forge_v1.proto:37-59](file://protocols/cursor/git_forge_v1.proto#L37-L59)
- [git_forge_v1.proto:434-443](file://protocols/cursor/git_forge_v1.proto#L434-L443)
- [git_forge_v1.proto:486-502](file://protocols/cursor/git_forge_v1.proto#L486-L502)
- [git_forge_v1.proto:708-723](file://protocols/cursor/git_forge_v1.proto#L708-L723)

### 搜索与文本检索
- Grep：GrepRepoRequest/Response、GrepMatch、GrepSubmatch、GrepSearchOptions、GrepLineKind、GrepRepoChunk

用途：在仓库范围内进行正则/字面量搜索，支持上下文行、包含/排除、最大行数限制。

**章节来源**
- [git_forge_v1.proto:608-657](file://protocols/cursor/git_forge_v1.proto#L608-L657)

### 标签与对象
- 标签：GetTagRequest/Response、Tag
- 树与条目：Tree、TreeEntry
- 文件统计：FileStats、CommitDiffStats

用途：版本标记、对象模型与变更统计。

**章节来源**
- [git_forge_v1.proto:573-582](file://protocols/cursor/git_forge_v1.proto#L573-L582)
- [git_forge_v1.proto:908-922](file://protocols/cursor/git_forge_v1.proto#L908-L922)
- [git_forge_v1.proto:409-414](file://protocols/cursor/git_forge_v1.proto#L409-L414)
- [git_forge_v1.proto:141-146](file://protocols/cursor/git_forge_v1.proto#L141-L146)

### 本地开发信息与仓库根
- GetLocalDevInfoRequest/Response：返回 repo_uuid 与 git_forge_root_dir

用途：调试与工具链对接，便于定位仓库根目录。

**章节来源**
- [git_forge_v1.proto:518-526](file://protocols/cursor/git_forge_v1.proto#L518-L526)

### 远程仓库获取与安全
- RemoteRepository.acquire：仅允许 https/http URL，克隆到缓存目录，记录 HEAD revision 作为 identity
- 错误处理：URL 不支持、git 命令失败、IO 错误均返回明确错误

用途：为上游仓库提供受限的 HTTPS 获取能力，避免执行任意协议与不安全主机。

```mermaid
flowchart TD
Start(["开始"]) --> Parse["解析 URL"]
Parse --> Scheme{"scheme 是否为 http(s)?"}
Scheme --> |否| ErrUrl["返回 UnsupportedUrl 错误"]
Scheme --> |是| CacheKey["计算 SHA256 作为缓存键"]
CacheKey --> Clone{"本地是否存在 .git ?"}
Clone --> |否| DoClone["临时目录 clone --depth 1"]
DoClone --> CloneOK{"clone 成功?"}
CloneOK --> |否| ErrGit["返回 Git 错误"]
CloneOK --> |是| Move["原子移动到目标路径"]
Clone --> |是| RevParse["rev-parse HEAD"]
Move --> RevParse
RevParse --> Ok(["返回 RemoteRepository{path, identity}"])
```

**图表来源**
- [remote_git.rs:18-62](file://crates/semble-core/src/source/remote_git.rs#L18-L62)

**章节来源**
- [remote_git.rs:1-76](file://crates/semble-core/src/source/remote_git.rs#L1-L76)

## 依赖关系分析
- 协议层（git_forge_v1.proto）定义了跨语言的数据契约，被客户端与服务端共同使用
- 远程仓库获取（remote_git.rs）依赖系统 git 命令与标准库，用于受限的 HTTPS 获取
- 源码发现与安全（source/mod.rs）暴露统一入口，将 remote_git 纳入整体源码发现流程

```mermaid
graph LR
Proto["git_forge_v1.proto"] --> ImplA["客户端实现"]
Proto --> ImplB["服务端实现"]
SourceMod["source/mod.rs"] --> RemoteGit["remote_git.rs"]
RemoteGit --> OS["操作系统 git 命令"]
```

**图表来源**
- [git_forge_v1.proto:1-930](file://protocols/cursor/git_forge_v1.proto#L1-L930)
- [source mod.rs:1-9](file://crates/semble-core/src/source/mod.rs#L1-L9)
- [remote_git.rs:1-76](file://crates/semble-core/src/source/remote_git.rs#L1-L76)

**章节来源**
- [git_forge_v1.proto:1-930](file://protocols/cursor/git_forge_v1.proto#L1-L930)
- [source mod.rs:1-9](file://crates/semble-core/src/source/mod.rs#L1-L9)
- [remote_git.rs:1-76](file://crates/semble-core/src/source/remote_git.rs#L1-L76)

## 性能考虑
- 批量接口优先：使用 BatchGetBlobOids、BatchGetRepoContent、BatchGetCommitMetadata 降低网络往返
- 分页与游标：利用 page/page_cursor/next_page_token/has_more/next_cursor 控制单次负载
- 大小限制：在 GetRepoContent/BatchGetRepoContent 中设置 max_file_size，避免传输超大文件
- 差异与历史：GetCommitDiff/GetPullRequestDiff 支持 include_patches、include_file_stats、page_size 等选项，按需开启
- 扫描上限：GetFileHistoryWithDiffStats 支持 max_commits_scanned，防止全仓扫描
- 模糊搜索与 grep：合理设置 limit/max_results/max_lines，结合 includes/excludes/filter_path 缩小范围
- 远程获取：RemoteRepository 使用 --depth 1 浅克隆，减少带宽与时间

[本节为通用指导，不直接分析具体文件]

## 故障排除指南
- URL 不被支持：确保使用 https/http 且包含 host，否则 acquire 会返回 UnsupportedUrl
- git 命令失败：检查网络、代理、证书与凭据；错误信息来自 stderr
- 空结果或找不到路径：确认 repo_uuid、ref/revision、path 是否正确；必要时使用 ResolveRefPath 解析
- 差异过大导致超时：启用分页、限制 page_size、关闭不必要的 include_patches/include_file_stats
- 历史扫描过慢：设置 max_commits_scanned，或使用 next_cursor 分步获取
- 合并冲突：先调用 CanMerge/PrepareChangeMerge 预检，再决定 merge/squash/rebase 策略
- 权限问题：服务端应校验 repo_uuid 对应仓库的读写权限，拒绝未授权写操作（如 CreateBranch/DeleteBranches/FastForwardRef/CreateCommitFromFiles 等）

**章节来源**
- [remote_git.rs:18-62](file://crates/semble-core/src/source/remote_git.rs#L18-L62)
- [git_forge_v1.proto:434-443](file://protocols/cursor/git_forge_v1.proto#L434-L443)
- [git_forge_v1.proto:486-502](file://protocols/cursor/git_forge_v1.proto#L486-L502)
- [git_forge_v1.proto:87-102](file://protocols/cursor/git_forge_v1.proto#L87-L102)
- [git_forge_v1.proto:762-779](file://protocols/cursor/git_forge_v1.proto#L762-L779)

## 结论
该协议以清晰的请求/响应消息体系，覆盖了 Git 仓库的核心操作与高级特性。配合批量、分页、大小限制与扫描上限等机制，可在保证功能完整性的同时兼顾性能与稳定性。建议在服务端实现中强化权限校验与安全边界，并在客户端侧合理使用批量与分页接口，以获得更优的体验与吞吐。