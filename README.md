<p align="center">
  <img src="cmd/cfhost/web/assets/cfhost-logo.svg" alt="CFHost Logo" width="180">
</p>

<h1 align="center">CFHost</h1>

<p align="center"><strong>面向威联通、群晖、飞牛及其他 NAS 的 Cloudflare 优选、域名验证与 Hosts 自动管理服务。</strong></p>

<p align="center">
  <code>QNAP / Synology / fnOS</code> · <code>Cloudflare 优选</code> · <code>Smart Repair</code> · <code>Tracker announce</code> · <code>Hosts 管理</code>
</p>

CFHost 基于 [XIU2/CloudflareSpeedTest](https://github.com/XIU2/CloudflareSpeedTest) 的测速核心，为 NAS 提供 WebUI、Smart Repair、Full Optimize、Tracker 真实 announce、宿主机 Hosts 管理、分批域名验证、实时测速进度和 GitHub 映射同步。QNAP 可选用父目录挂载，在容器重建或系统重新生成 Hosts 后，自动恢复 CFHost 的受管规则。 [QNAP 恢复模式](deploy/qnap/README-amd64.md#可选目录挂载)

**当前正式版本 CFHost 1.0.2**。自动维护分批续跑、候选刷新、Hosts 绑定保护和 UI 教程见 [1.0.2 发布说明](docs/releases/1.0.2.md)。固定镜像和部署包见 [CFHost 1.0.2](https://github.com/zyk1172/Qnap-CFST/releases/tag/cfhost-v1.0.2)。版本号属于 CFHost 服务层，上游 CloudflareSpeedTest 使用独立版本号。

> **群晖和飞牛适配尚未在真实设备上运行过，也未实测其图形安装流程。** 本次确认的是 Linux amd64 Docker 环境中的配置、运行、Hosts 和持久化行为，以及 ARM64 二进制交叉编译；不代表所有 NAS 机型、DSM / fnOS 版本或 ARM64 设备都已验证。设备路径、权限、容器应用版本和重启后的系统 Hosts 行为需要按实际环境确认。

它解决的不是单纯“找一个延迟最低的 Cloudflare IP”，而是：

```text
CFST 找候选
   ↓
按 latency / bandwidth / normal / follow 策略处理
   ↓
逐域名验证实际可用性
   ↓
Tracker 可选真实 announce
   ↓
生成当前有效映射
   ↓
事务式写入 NAS /etc/hosts
   ↓
失效时只 Repair 该域名
   ↓
需要时手动 Full Optimize
```

## 主要功能

- **CFST 优选**：复用 CloudflareSpeedTest 的成熟测速核心。
- **连续失败自动暂停**：独立域名连续修复失败达到 30 次后，暂停该域名的自动修复、自动优化验证、样本发现和 Tracker 保活，不再由它触发全局测速。已有失败记录同样生效；保留当前 Hosts 映射。每次打开管理网页都会弹窗列出暂停域名，可在域名页面手动恢复维护并清零计数。显式手动维护可检查暂停中的站点；成功后清零失败计数，失败则保留自动暂停。跟随域名仍按原规则同步映射。
- **Hosts 绑定保护**：新版部署需将宿主机 Hosts 的父目录只读挂载到 /host/etc-check，并设置 HOSTS_VERIFY_PATH=/host/etc-check/hosts。默认 /etc/hosts 绑定缺少校验路径或 inode 不一致时拒绝写入和 GitHub 同步。维护开始前检查绑定、受管标记和写入权限；异常时暂停自动 Repair、Optimize、保活与候选补充，仅按 5、10、20、30 分钟的间隔在本地复查，暂停状态持久化。恢复后沿用原调度和测速冷却，手动维护可立即复查。写入前后仍检查绑定；若探测期间文件被替换，保留已完成的失败观测和退避，回滚未应用的映射与 Tracker 排除状态，页面不再把旧映射显示为当前健康。旧容器升级时必须添加校验挂载；只读挂载仍可能暴露目录内可读文件，请限制容器访问。
- **候选保护**：默认共享池最多保存 20 个带宽实测地址和 10 个仅测延迟的备用地址。每次测速合并两个来源，同一 IP 只保留一份证据。只有延迟策略可以验证备用地址。调整下载数或储备下限会相应调整容量，合计上限 200。
- **HTTP API 自定义验证**：对于 latency/bandwidth HTTP 域名，可在域名编辑器中配置 GET/POST、多个请求头、请求正文引用、正文类型和成功响应正则。默认只接受 2xx，且拦截已配置的挑战页特征；业务失败仍返回 200 的 API 应配置成功正文正则。普通 normal 策略跳过验证，不能与自定义探测同时使用；POST 会用于多个候选，只能选择不会修改数据的查询接口。
  - 所有自定义请求头和正文都只存引用，不将密钥明文放到 CFHost 配置。使用 `env:CFHOST_PROBE_变量名` 或 `file:文件名`，后者读取容器 `/run/secrets/cfhost/域名/文件名`，每个域名只能读取自己目录。例如请求头填 `x-api-key=file:mteam-key`；Basic 或 Bearer 的完整值需由对应文件/环境变量提供。使用环境变量时，必须同时设置对应的 `_HOST` 变量为精确域名，例如 `CFHOST_PROBE_MTEAM_KEY_HOST=api.m-team.cc`；不匹配时拒绝读取。
  - 在 NAS 上通过安全凭据管理方式准备凭证文件，将专用目录以只读方式挂载至 `/run/secrets/cfhost`；文件必须是普通文件，不能是符号链接。环境变量可在容器管理界面或检查信息中被有权限的管理员查看，优先使用只读文件。
  - 自定义探测不接受 URL 查询字符串或跨域、跨端口、HTTPS 降级跳转；不会记录或展示请求头、正文、响应正文及重定向 URL。正文正则和路径为普通配置，不要填写密钥。引用不存在时显示验证失败，不会尝试无凭证请求。
- **手动操作优先**：网页/API 的手动测速、Repair、Full Optimize 和单域名维护可跳过程序内部的全局间隔、源失败退避、已记录的源冷却、站点检查等待、连续失败自动暂停和刷新失败阈值，并重新检查已失败候选。手动下载使用完整配置，不受自动恢复探测的 5 个 IP / 3 秒限制。不会修改持久配置中的这些限额；后续自动任务仍遵守它们。一次手动动作不会对相同下载器任务重复发送汇报 RPC。任务互斥、Hosts 绑定保护、凭据验证、响应判定及每次请求/测速超时继续生效。
- **自动测速限流与隔离**：429 或带 Retry-After 的 503 会停止本轮后端下载请求，并持久化服务端反馈。自动任务遵守全局预算、源冷却和逐步延长的本地等待；冷却后先做最多 5 个 IP、每个最多 3 秒的恢复探测。新的显式手动操作可以再次尝试，但服务端实际拒绝仍会记录并停止该轮下载，不自动连续换源重试。
- **自动测速预算**：`repair.refreshCooldownMinutes` 是所有自动入口的测速最小间隔（另加正向抖动）。下载器的新失败先验证缓存，多个故障站点共享一次刷新。手动执行同样持久化尝试时间和服务端反馈，避免随后自动任务立即重扫；`cfst.adaptiveRateLimit` 不能关闭自动预算。旧 `degraded*` 参数仅用于自动冷却恢复探测。
- **站点独立退避**：独立站点失败后，按 Repair 间隔指数增加下次检查等待，上限使用 `repair.refreshMaxBackoffMinutes`（另加抖动）；等待期间不增加失败计数，也不由它触发全局测速。其他站点继续维护。缺失样本、缺失凭据和认证失败不会通过反复换 IP 修复；连续失败 30 次的暂停规则继续生效。手动维护跳过这些程序内部等待；服务器响应仍按真实结果判定。
- **候选证据复用**：新测速合并未过期的旧候选（最多 200 个），同一 IP 保留最新证据及测速源，旧时间不刷新。每个域名保存本次遍历已失败的候选，新配置默认每批最多验证 3 个，已有配置沿用设置值。若还有候选待验证，下一批（含重启后）从原进度继续。全部候选验证失败后，域名按退避计划重试，并重新验证仍在缓存中的候选，让网络恢复后的旧候选有机会重新通过验证。新观测和验证配置变化也会重新开放相应候选。
- **候选储备补充**：开启自动 Repair 后，即使当前映射全部健康，也会在空闲时检查未过期候选。默认低于 10 个时申请一次独立补充，两次测速尝试至少间隔 360 分钟并加入正向抖动，同时遵守全局间隔、各源退避与 Retry-After；失败或结果不足也不会连续刷新。按活动策略统计可用候选，未测带宽的地址不计入 normal/bandwidth 储备。补充只合并候选池，不验证域名、不改映射或 Hosts、不发布同步；到期的 Repair 和保活优先。全部域名禁用、跟随或暂停时不触发。`repair.candidateMinCount=0` 可关闭补充，间隔使用 `repair.candidateRefreshMinutes`；旧配置补入默认值。
- **多个测速源**：默认包含上游地址 `https://cf.xiu2.xyz/url` 和 `https://speed.cloudflare.com/__down?bytes=90000000`。`cfst.downloadUrl` 保持为主地址，`cfst.downloadUrls` 为其他地址列表；旧配置会补入另一个默认源，显式空列表可保留单源。每轮只选择一个可用源并持久化轮换位置，自动任务对故障源逐步退避，并遵守同一全局测速间隔，不为轮换增加测速总次数。相同 origin 去重；跳转到相同后端的地址共享冷却，自动任务对已知冷却中的后端在跳转发送前拦截。每轮下载尝试次数不超过 downloadCount，避免为凑足合格 IP 而不断扫完整个池。源地址必须支持经候选 IP 访问对应 CDN；上游默认地址并不保证当前可用。
- **测速状态可见**：页面显示每个源的冷却/失败、最近使用的源和触发原因、最早测速时间、候选过期及站点剩余待验证数量。轮换只分散不同后端的请求，减少总测速次数主要依靠候选复用与缓存遍历。
- **Smart Repair**：优先直连验证当前 IP。延迟策略随后优先验证该域名最近成功且仍在候选有效期内的地址，以及 CFHost 系统解析器返回的最多 2 个合格地址，之后才遍历共享候选。每次遍历最多做一次 1 秒 DNS 查询，解析结果最多保留 5 分钟作为本次验证的临时线索。解析结果受容器 Hosts 和上游 DNS 配置影响，现用 IP 会在普通 Repair 中去重，`198.18.0.0/15` 等不合格地址不会进入线索。地址去重后共用每批验证配额，域名线索不写入共享候选池，也不计入候选储备。带宽策略仍要求实测带宽。普通 Repair 遇到现用 IP 的传输失败，会在续跑及候选刷新交接时各复验现用 IP 一次，每次占用当批一个验证名额。直连复验成功即保留原映射并结束该域名的验证。
- **维护分批续跑**：手动 Repair、完整优化、单域名维护和自动 Repair 共用验证器，默认使用 120 秒网络验证时间片、每域名 30 秒、3 个域名并发，未完成任务默认 30 秒后续跑；自动任务每 30 秒检查一次，手动续跑每秒检查到期时间。已完成域名不在续跑中重复验证，候选失败证据与未完成阶段持久化，重启后继续。时间片耗尽不增加失败次数，不把未验证映射标为健康；成功结果继续通过原有单一 Hosts 提交机制保存。样本发现与下载器读取最多占时间片的四分之一（上限 15 秒），提交/同步单独收尾并记录耗时。
  - 配置位于设置的 Repair 分区：`repair.timeSliceSeconds`（10～600）、`domainSliceSeconds`（3～300）、`concurrency`（1～8）、`continueAfterSeconds`（5～300）。优先遍历未试过的候选。手动维护在遍历后仅对首个临时失败的候选按 HTTP 或 Tracker 尝试次数上限复查。请求超时上限为域名和整轮时间片的一半。Repair 先验现用 IP，候选首批至少有三个位置且两类证据齐备时，会给另一类地址一个位置。找到可用地址即结束该域名的验证。手动任务在关闭自动 Repair 时也会续跑。缓存耗尽时同一任务的域名共享一次测速。测速遵循单独的超时设置，页面展示延迟筛选和下载进度。
  - 自动探测开始至少间隔 250 ms，真实 Tracker announce 探测串行。仅实际 TCP 建连失败可在当轮同 IP 间复用 5 秒；HTTP、TLS、认证及正文判定仍按域名独立执行。
- **候选生成与维护分离**：自动修复、储备补充和周期优化合并候选刷新请求；CFST 独立运行且保持单实例及原有持久预算，不占用映射维护任务槽，不直接修改 Hosts。新的候选就绪后立即唤醒对应域名验证，周期优化也分批提交。后台生成与前台维护分别显示状态和历史，排队、未完成及真实失败分别展示。手动维护优先清除对应的旧自动续跑请求，映射任务仍互斥。
- **Full Optimize**：手动执行会重新测速并允许全部域名重选 IP，周期执行默认关闭。完整优化按共享候选的测速排名验证，不给历史直连地址或 DNS 临时线索优先权。
- **四类选择策略**
  - `latency`：验证域名后按 loss → delay → speed
  - `bandwidth`：验证域名后按 loss → speed → delay
  - `normal`：不做 HTTP/Tracker 有效性验证，直接取 CFST 候选中延迟最低的 IP
  - `follow`：不独立测速或验证，直接复用另一个已有非 follow 域名的当前映射 IP
- **严格 HTTP 验证**：支持重试、跳转、正文大小、Challenge / 占位页识别。失败分类区分 DNS、TCP、TLS、HTTP、Cloudflare 1034、限流、认证和业务响应。遇到限流、认证失败或明确的业务拒绝时结束本轮候选遍历。验证保持直连，环境代理的结果不会用于提交 Hosts 映射。
- **Tracker 真实 announce**：使用真实种子样本验证候选 IP 是否真正能用于 PT Tracker。
- **下载器自动取样本**：支持 Transmission 与 qBittorrent；每个 Tracker 域名只取 1 个已完成 v1 种子样本，手工样本仍具有最高优先级。
- **Transmission 实际 Tracker 健康反馈**：Repair 会读取 `tracker_stats`。如果当前已评估的种子都收到正常 announce 或「多 IP 汇报同一资源」回报，最近一次回报在 30 分钟内且晚于已知的映射切换，普通 Repair 可以在 CFHost 直连探测遇到可换 IP 的故障时保留现有映射。完整优化按测速排名检查候选。候选刷新交接时，符合恢复复验条件的原 IP 优先检查，直接验证均未通过时才依据健康回报保留原映射。限流、认证或其他业务拒绝结束本轮并进入站点退避，候选就绪也不会跳过该等待。页面将基于下载器回报的保留显示为「直连待确认」。Tracker 候选可凭正常 announce 或「多 IP 汇报同一资源」回报通过连接验证。
- **维护后的下载器恢复**：Repair 的快捷完成分支、单域名维护和完整优化均在映射成功提交后接续现有 Transmission 保活流程；写入失败时不触发。样本通过不等于下载器已恢复，自动恢复仍保留 2 分钟观察窗口和 30 分钟最小主动汇报间隔；显式手动维护可越过这些等待，同一手动动作不会重复发送相同任务的汇报。
- **样本状态可见**：域名页直接显示 `未获取 / 待探测 / Tracker 已接受汇报 / Tracker 连接正常 / 候选可达但汇报被拒或未确认 / 探测失败`，并标明手工或下载器来源。
- **单域名维护**：每个域名都有独立“维护”按钮，只检查/修复该域名，并同步直接跟随它的域名；即使需要刷新 CFST，也不会重新选择其他独立域名的映射。
- **全部清空受管 Hosts**：概览快捷操作提供“全部清空”，确认后仅删除 `CFHOST MANAGED` 区块，逐字节保留其他规则、注释、换行和其他管理程序的区块。原地写入、备份、校验和失败回滚保持生效。清空会持久关闭自动应用，防止后台立即写回；保留域名配置、候选和内部映射，之后可手动应用或重新开启自动应用。不会清空 NAS 的整份 Hosts。
- **NAS Hosts 管理**
  - 只管理自己的 Marker
  - 保留非受管内容
  - 原地写入，保持 inode
  - 写前备份
  - 写后校验
  - 失败自动回滚
- **QNAP Hosts 恢复**：选用父目录部署并开启自动应用后，CFHost 可从原 `/data` 中已应用的映射恢复自己的区块。NAS 原有记录、注释和换行保持原样。 [启用与验证](deploy/qnap/README-amd64.md#可选目录挂载)
- **旧版本迁移**：可导入旧 CF-YX Marker 和 `legacy-hosts-map.tsv`。
- **GitHub 原子同步**：一次 commit 同时发布 `hosts-map.tsv` 和 `status.json`。
- **运行历史与日志**：保存最近任务、耗时、候选数量、映射变化和错误信息。
- **统一品牌资源**：浏览器标签页、启动画面、左侧栏与 README 共用项目图标，保持 WebUI 与项目主页视觉一致。
- **MoviePilot V3 风格 WebUI**
  - Dashboard
  - 域名管理
  - 候选 IP
  - 任务与历史
  - 实时日志
  - 设置
  - Light / Dark / Glass / 跟随系统
  - Cmd/Ctrl + K 命令面板
  - 响应式手机 / 平板布局

---

# 默认行为与使用边界

| 项目 | 1.0 行为 / 限制 |
| --- | --- |
| 自动运行 | 全局自动 Repair、自动应用 Hosts、周期 Full Optimize、GitHub 同步默认关闭。真实 Tracker announce 和自动发现样本默认开启，但下载器连接默认未启用；手动执行相关任务仍可能向站点发请求。已有 Transmission keepalive 观察任务可触发后台 Repair，不能把关闭自动 Repair 理解为暂停所有后台动作。 |
| 网站验证 | 默认使用 HTTPS，检查状态、正文与 Challenge / 占位页特征。小正文 API、登录页和站点规则可能误判；验证通过不等于登录、下载或所有路径都正常。跨域跳转的后续域名走自身解析，不代表原候选 IP 承载了全部跳转。 |
| 测速结果 | 延迟和吞吐来自当次网络与测速 URL，无法保证全天最快或具体业务下载速度。优选只适合允许通过候选 Cloudflare IP 访问的域名。 |
| `normal` / `follow` | `normal` 跳过域名验证；`follow` 只同步目标 IP、不验证自身可用性，且不支持自跟随或链式跟随。映射存在不等于该域名已验证成功。 |
| Tracker | 样本验证支持 HTTPS announce、40 位 v1 info-hash；不支持 UDP / 明文 HTTP Tracker 或纯 v2 样本。合法业务拒绝可表示候选可达，不能解决 passkey、账号、种子注册、站点风控等问题。 |
| 下载器 | Transmission 与 qBittorrent 支持自动取样本；主动 reannounce 保活和完整运行时健康反馈针对 Transmission。自动发现本身只读；保活可能对连接失败的种子发 reannounce，请按站点规则使用。 |
| Hosts 生效 | 默认只管理当前 NAS 的系统 Hosts。其他容器、局域网设备和使用独立 DNS / DoH 的应用不会自动继承；具体共享文件配置见 [部署说明](deploy/README.md#hosts-生效范围)。 |
| 系统恢复 | QNAP 父目录模式支持自动恢复 CFHost 受管规则，需要启用自动应用并保留原 `/data`。仍使用单文件挂载的容器若指向旧文件，需重新建立绑定并验证解析。 |
| 平台范围 | Docker / Compose 下的 Linux amd64、arm64；不是群晖 SPK、QNAP QPKG 或飞牛原生应用安装包。32 位 ARM、无容器套件机型、旧 Compose 与所有 NAS 固件版本不保证兼容。 |
| 局域网与凭据 | 面向可信局域网，没有内置登录、多用户或 TLS 接入。密码输入框遮罩不等于加密存储；配置 / API / 备份及样本文件可能包含密码或 passkey。 |
| 数据与同步 | 配置与状态依赖 `/data` 持久化，不提供多实例协调。GitHub 同步只发布映射和状态，不会自动应用到远端设备；同步失败不撤销已成功的本地 Hosts 写入。 |
| 健康状态 | `/healthz` 返回服务状态和版本。开启自动应用或 GitHub 同步时，Hosts 预检异常或维护暂停会返回 503。测速、目标站点、下载器和消费者解析需要独立验证。 |

首次使用请先确认下载器实际如何解析域名，手动维护少量域名并检查结果，再按需开启自动应用和周期任务。更完整的参数、判定语义与未覆盖事项见 [1.0 发布说明](docs/releases/1.0.0.md)。

---

# 选择 NAS 部署方式

CFHost 使用 Linux 容器运行，预构建的 `cfhost` 镜像支持 `linux/amd64` 与 `linux/arm64`，Docker 会按设备架构自动选择。

| 设备 | 部署入口 | 数据目录默认值 |
| --- | --- | --- |
| 威联通 QNAP | [amd64 安装说明](deploy/qnap/README-amd64.md) · [多架构 Compose](deploy/qnap/compose.yaml) · [可选恢复模式](deploy/qnap/README-amd64.md#可选目录挂载) | `/share/Container/cfhost/data` |
| 群晖 Synology | [Container Manager 项目安装](deploy/synology/README.md) | `/volume1/docker/cfhost/data` |
| 飞牛 fnOS | [Docker Compose 安装](deploy/fnos/README.md) | 项目目录下的 `data` |
| 其他 Linux NAS | [通用 Compose 安装](deploy/generic/README.md) | 项目目录下的 `data` |

设备需要支持 Docker / 容器应用，具体群晖机型以套件中心是否提供 Container Manager 为准。32 位 ARM 设备暂不提供预构建镜像。

首次部署、下载器网络设置以及宿主机 / 容器 Hosts 的生效范围，请先看 [NAS 通用部署说明](deploy/README.md)。以下保留 QNAP amd64 的详细安装步骤。

---

# QNAP amd64 快速部署

适用于 Intel / AMD x86_64 QNAP NAS。

> Docker 平台名统一叫 `linux/amd64`。Intel x86_64 机型同样使用这个架构。

## 1. 镜像

推荐使用专用 QNAP amd64 镜像：

```text
ghcr.io/zyk1172/qnap-cfst:cfhost-amd64
```

**首次安装或从旧镜像升级时，请用所选部署模式的 Compose 创建或重建容器。** 单文件和父目录模式都需要把 NAS 的 `/etc` 只读挂载到 `/host/etc-check`，并设置 `HOSTS_VERIFY_PATH=/host/etc-check/hosts`。在 Container Station 手动创建容器时，请按部署模式填写挂载和环境变量。 [镜像启动参数](deploy/README.md#从镜像创建或升级容器)

镜像固定为：

```text
linux/amd64
```

如果 GHCR Package 已设为 **Public**，可以匿名拉取。

如果仍是 Private，需要先登录：

```bash
docker login ghcr.io
```

---

## 2. 准备持久化目录

推荐：

```text
/share/Container/cfhost/data
```

SSH 下可以先创建：

```bash
mkdir -p /share/Container/cfhost/data
```

这个目录会保存：

```text
config.json
state.json
hosts-backup-*
tracker-samples.tsv
tracker-samples.auto.tsv
github-token
legacy-hosts-map.tsv
```

重建或升级容器不会丢失配置和运行状态。

---

## 3. Container Station Compose

在 QNAP **Container Station → 应用程序 → 创建** 中导入所选文件的完整内容。默认使用单文件挂载。如果 QNAP 重启或变更网络时会重新生成 Hosts，可选父目录恢复模式。 [默认 Compose](deploy/qnap/compose-amd64.yaml) · [恢复模式 Compose](deploy/qnap/compose-hosts-recovery.yaml)

默认无需额外填写环境变量。

使用默认单文件配置时，可按需覆盖环境变量：

```env
CFHOST_IMAGE=ghcr.io/zyk1172/qnap-cfst:cfhost-amd64
CFHOST_PORT=9876
CFHOST_DATA_DIR=/share/Container/cfhost/data
CFHOST_HOSTS_FILE=/etc/hosts
CFHOST_HOSTS_DIR=/etc
CFHOST_DOCKER_TARGETS=0
TZ=Asia/Shanghai
```

仓库中也提供现成文件：

```text
deploy/qnap/compose-amd64.yaml
deploy/qnap/compose-hosts-recovery.yaml
deploy/qnap/.env.amd64.example
deploy/qnap/README-amd64.md
```

---

## 4. 启动后访问

默认：

```text
http://QNAP-IP:9876
```

首次启动会自动创建：

```text
/share/Container/cfhost/data/config.json
/share/Container/cfhost/data/state.json
```

然后直接在 WebUI 中配置：

- 受管域名
- HTTP / Tracker 类型
- latency / bandwidth 策略
- CFST 延迟、丢包和速度阈值
- Smart Repair
- Full Optimize
- Hosts 自动应用
- Tracker 真实 announce
- Transmission / qBittorrent 自动发现测试种子
- GitHub 同步

---

# 为什么这样挂载 Hosts

QNAP Compose 默认使用单文件读写挂载，并通过独立的只读目录核对文件是否已被系统替换。

```yaml
- /etc/hosts:/host/etc/hosts:rw
- /etc:/host/etc-check:ro
```

升级时可继续使用已有的 `CFHOST_HOSTS_FILE` 和 `CFHOST_HOSTS_DIR` 设置。

容器内：

```text
HOSTS_PATH=/host/etc/hosts
```

这里修改的是 **NAS 宿主机的真实 `/etc/hosts`**。

不要写成：

```yaml
- /etc/hosts:/etc/hosts
```

Docker 自己会管理容器内部的 `/etc/hosts`，直接覆盖它容易和 Docker 的 Hosts 机制冲突。

CFHost 会：

1. 校验现有 Marker。
2. 保留非受管 Hosts 内容。
3. 写入前备份。
4. 原地 truncate + write，保持 inode。
5. fsync 后重新读取验证。
6. 只有文件身份和内容仍匹配本次写入时，才会在写入失败后尝试恢复旧内容。

---

## Hosts 重启恢复与容器目标

- 父目录模式通过目录访问 NAS 当前的 `/etc/hosts`，适用于系统可能重新生成 Hosts 的 QNAP。保留原 `/data`，启用自动应用，并确认存在已应用的规则备份。**以 `/etc` 为源目录时，容器拥有整个宿主机 `/etc` 的写权限。启用前须信任镜像并限制 WebUI 访问。** [启用与验证步骤](deploy/qnap/README-amd64.md#可选目录挂载)
- CFHost 启动时及运行期间定期检查 Hosts，从 `/data/state.json` 恢复已应用的规则，`/data/hosts-last-applied.json` 记录该规则备份。恢复只更新受管区块，保留 NAS 当前记录的原始字节和 inode，恢复过程本身无需触发测速或 Tracker 探测。
- 未建立规则备份时，先确认映射可用并成功应用一次。手动清空或关闭自动应用后，CFHost 不会在下次启动时还原旧规则。依赖服务仍需检查自己的文件绑定和实际解析。
- 容器目标功能默认关闭。取消 Compose 中 Docker socket 挂载的注释，设置 CFHOST_DOCKER_TARGETS=1 并重建 CFHost（保留 /data）。**Docker socket 提供极高的宿主机权限，CFHost 没有内置认证，绝对不要公开 WebUI 或允许不可信用户访问。**
- 在 WebUI 设置 → Hosts 与 Tracker → 容器 Hosts 管理中勾选目标并保存。目标须使用 Docker 独立 Hosts，支持 root exec、sh、cat、cmp、stat、base64、mktemp 和 `/proc/self/fd`；已显式挂载 Hosts 或其父目录的容器拒绝修改。无需挂载宿主机 Hosts；旧挂载需要先在目标容器配置中移除并按原配置重建一次。
- 成功提交映射后即时尝试同步所选容器；周期检查负责启动、重启、重建及漂移恢复。每个容器独立报告结果，失败不撤销宿主机已提交结果。长任务期间检查延后。只有明确变化才写入；不重启目标容器。应用 DNS 缓存和既有连接不保证即时切换。
- 取消勾选并保存会持久化单容器清理任务，只清除该容器 CFHOST MANAGED 区块；设置中的「清理规则」按钮也可单独清理并关闭其同步。不会修改宿主机或其他容器。停止、缺失或写入失败的目标将在启动和周期检查时重试，重新勾选取消待清理任务。清理任务按容器名称追踪。

# Tracker 真实 announce

普通网站只需要 HTTP 验证；PT Tracker 可以启用真实 announce 验证。

CFHost 支持两种样本来源：

1. **手工样本**：`/data/tracker-samples.tsv`
2. **自动发现样本**：`/data/tracker-samples.auto.tsv`

手工样本优先级更高，不会被自动发现覆盖。

## 从 Transmission 自动发现

在 WebUI：

```text
设置 → Hosts 与 Tracker
```

填写 Transmission RPC 地址、用户名和密码即可。

例如同一台 NAS 上：

```text
http://192.168.1.10:9091/transmission/rpc
```

不要填 `127.0.0.1`，因为 CFHost 默认运行在 Docker bridge 网络中，容器里的 localhost 指向 CFHost 自己。

Transmission 自动发现：

- 兼容 Transmission 4.1+ JSON-RPC 2.0
- 兼容旧版 `torrent-get` RPC
- 使用正常的 `X-Transmission-Session-Id` 409 握手
- 先只读取轻量 torrent 元数据
- 只选已完成 / 正在做种的 40 位 v1 info-hash
- 分批读取 Tracker，避免一次拉取整个 PT 库的 tracker 数组
- **每个目标 Tracker 域名找到 1 个样本后就停止继续寻找该域名**
- Repair / 单域名维护会针对这个样本种子额外读取 `tracker_stats`，检查 Transmission 真实做种路径的最近 announce 状态
- `Could not connect to tracker`、announce timeout 等连接层错误会直接触发当前域名修复；普通 Tracker 业务拒绝不会误触发


### 在域名页查看样本状态

自动发现完成后，不需要再去查看 `tracker-samples.auto.tsv` 判断是否成功。域名管理表会直接显示：

```text
未获取
已获取 · 待测试
Tracker 已接受汇报
Tracker 连接正常
样本失败
无需样本
```

其中：

- `已获取 · 待测试`：已经从 Transmission / qBittorrent 或手工文件取得样本，但还没有对当前候选 IP 做真实 announce。
- `Tracker 已接受汇报` 表示收到正常 announce 响应。业务错误显示为“候选可达，汇报被拒”。“Could not connect to tracker”这类上游连接失败会显示为样本失败。
- `Tracker 连接正常` 表示收到「多 IP 汇报同一资源」回报，已验证到达 Tracker。详情保留站点原文。
- `样本失败`：网络/TLS/HTTP/Tracker 响应格式层面没有打通。
- `无需样本`：HTTP 域名、关闭真实 announce，或使用 `normal` 策略的 Tracker。

编辑 Tracker 域名时，同样会在表单底部显示该域名当前的样本状态。


## 从 qBittorrent 自动发现

填写 qBittorrent WebUI 地址、用户名和密码，例如：

```text
http://192.168.1.10:8080
```

CFHost 会读取 completed torrents，优先使用当前工作 Tracker；目标域名仍缺失时再按上限查询 torrent tracker 列表。

自动发现只读取 torrent hash、完成状态和 Tracker URL，不会：

- 暂停 / 恢复任务
- reannounce
- 修改 Tracker
- 删除任务
- 改变下载或做种状态

## 手工样本格式

如果需要手工维护：

```text
domain<TAB>announce_path<TAB>40位 info_hash<TAB>完整 HTTPS announce URL
```

默认位置（容器内）：

```text
/data/tracker-samples.tsv
```

NAS 上对应 `CFHOST_DATA_DIR/tracker-samples.tsv`；QNAP 默认示例为 `/share/Container/cfhost/data/tracker-samples.tsv`，群晖、飞牛按各自的数据挂载目录放置。

仓库提供：

```text
tracker-samples.example.tsv
```

Tracker 样本验证的“候选可达”要求：

- TCP 实际连接指定候选 Cloudflare IP
- TLS Host / SNI 仍使用 Tracker 域名
- HTTP 200
- 返回完整、合法的 bencode dictionary

只要已经收到 Tracker 的合法业务响应，就证明这个候选 IP 能到达 Tracker。因此：

- 正常 `interval / peers / peers6` 响应：Tracker 已接受汇报。
- 「多 IP 汇报同一资源」：连接验证通过，保留回报原文。普通 Repair 在现用 IP 上收到这条回报时保留当前映射，也不增加失败计数。
- `Missing key peer_id`、封禁、未注册种子等其他**业务错误**：显示候选可达、汇报被拒，不会因此继续更换 Cloudflare IP。
- `Could not connect to tracker`、`Could not connect to track...`、`Failed/Unable to connect to tracker` 等明确表示**未连到 Tracker/上游**的错误：样本失败，并继续尝试其他候选 IP。
- TCP/TLS 失败、HTTP 非 200、HTML Challenge、空响应或非法/截断 bencode：样本失败。

默认：

```text
retries = 2
required successes = 1
```

---

# Smart Repair 与 Full Optimize

## Smart Repair

自动维护遵循：

> **哪个域名坏了，就只修哪个域名。**

例如：

```text
A 当前 IP 正常 → 保持 A 原 IP
B 当前 IP 失败 → 只给 B 找替代 IP
C 当前 IP 正常 → 保持 C 原 IP
```

B 的修复流程：

```text
Transmission 样本种子的真实 tracker_stats
  ↓ 明确连接失败时直接判当前 IP 失效
CFHost 当前 IP 主动验证
  ↓ 失败
有效期内候选缓存
  ↓ 全失败
达到 failure threshold + cooldown
  ↓
完整 CFST 刷新候选池

如果是 Transmission 新出现的明确连接错误（例如 Could not connect to tracker），缓存候选仍无法解决时会立即刷新一次 CFST，不等待 failure threshold。旧的 Transmission 错误会用 last_announce_time 与最近成功修复时间比较，避免刚换 IP 后被旧错误再次触发。
  ↓
只继续解决仍 unresolved 的域名
```

即使 B 触发了新的 CFST，A / C 也不会因此重新选择 IP。

### 手动单域名维护

域名管理表每一行都有“维护”按钮。

单域名维护遵循 Smart Repair 的低扰动原则：

```text
只检查选中的域名
  ↓
Tracker 缺样本时只为该域名尝试自动发现
  ↓
先验证当前 IP
  ↓
失败后尝试缓存候选
  ↓
候选耗尽后申请一次共享 CFST 刷新
  ↓
修改这个域名的映射，并同步直接跟随它的域名
```

CFST 候选池属于全局测速结果，因此必要时会刷新候选池；但其他独立域名的当前 Hosts 映射不会因为这次手动维护而重新选择。直接跟随所选域名的 follow 映射会同步更新；目标无法解析时，也会移除对应的跟随映射。

默认：

- Repair 间隔：15 分钟
- candidate cache TTL：24 小时
- failure threshold：2
- Refresh 基础冷却：1 小时
- 最大退避：12 小时

## Full Optimize

Full Optimize 是明确的**全局重选**操作：

```text
强制 CFST
   ↓
按 latency / bandwidth 排序
   ↓
重新验证全部启用域名
   ↓
允许所有域名选择当前最优可用 IP
```

默认策略：

- **手动 Full Optimize：可随时执行**
- **周期性 Full Optimize：默认关闭**
- 只有主动打开 WebUI 中的“允许周期性全局优化”后，才按配置周期执行

旧版本的 `optimize.enabled=true` 不会自动迁移成周期全局换 IP。

---

# latency / bandwidth / normal / follow

## latency

适合 Tracker 和延迟敏感域名：

```text
loss → delay → speed → IP
```

## bandwidth

适合更关注下载吞吐的域名：

```text
loss → speed → delay → IP
```

默认 bandwidth 门槛：

```text
loss <= 0
delay <= 180 ms
speed >= 0.5 MB/s
```

## normal

普通策略不做域名级 HTTP 或 Tracker announce 验证。

它直接使用 CFST 已经完成测速和全局阈值筛选后的候选，并按照：

```text
delay → loss → speed → IP
```

选择延迟最低的 IP。

行为：

- HTTP 域名不发起 HTTP 有效性验证。
- Tracker 域名不要求测试种子，也不执行真实 announce。
- Smart Repair 有新鲜 CFST 候选时直接应用最低延迟 IP。
- 如果暂时没有新鲜候选但已有映射，先保留旧映射，不会因为“不验证”而删除 Hosts。
- Full Optimize 会重新运行 CFST，并直接为 normal 域名应用最低延迟候选。

latency 和 bandwidth 域名默认每批最多验证 3 个候选，成功后结束。未完成的域名从下一批继续，normal 和 follow 跳过独立域名验证。

## follow

follow 是显式的“映射跟随”策略，适合多个域名必须始终使用同一个 Cloudflare IP 的场景。

行为：

- 在域名编辑器原“站点组”位置选择一个已有域名作为跟随目标。
- 只有选择 `follow` 策略时“跟随域名”下拉框才启用；latency / bandwidth / normal 下该字段会被忽略并在保存时清空。
- 跟随域名不会独立跑 CFST、HTTP 验证、Tracker announce、Transmission 保活或候选选择。
- Repair / Full Optimize 先处理被跟随的独立域名，再把其最终 IP 原样同步给 follow 域名。
- 被跟随目标停用或当前没有有效映射时，follow 域名也会进入未解析状态，并移除旧的跟随映射，避免保留错误 IP。
- 不允许自跟随，也不允许 follow → follow 链式依赖，避免循环和多级状态传播。
- 删除一个仍被其他域名跟随的目标会被 WebUI 阻止；重命名目标域名时，WebUI 会同步更新引用。

旧配置中的 `group` / 站点组字段不再参与任何映射选择，配置再次保存后会自然移除。

---

# GitHub 映射同步

CFHost 可以把当前映射发布到独立仓库：

```text
hosts-map.tsv
status.json
```

两个文件通过 Git Data API 在 **同一个 commit** 中原子更新。

`status.json` 使用 schema 4，并单独统计 `follow_count`。`hosts-map.tsv` 保留原有前十列，在末尾增加 `follow_target` 列；follow 行的策略列为 `follow`、状态为 `FOLLOWED`，不生成独立验证时间或 HTTP 状态码。normal 行仍标记为 `SELECTED`。

默认 Token 文件（容器内）：

```text
/data/github-token
```

NAS 上对应 `CFHOST_DATA_DIR/github-token`，QNAP 默认示例：

```text
/share/Container/cfhost/data/github-token
```

也可以使用运行环境中的 `GITHUB_TOKEN`。

---

# 更新与固定版本

正式版多架构镜像（amd64 / arm64）：

```text
ghcr.io/zyk1172/qnap-cfst:cfhost-v1.0.2
```

固定 amd64 镜像：

```text
ghcr.io/zyk1172/qnap-cfst:cfhost-amd64-v1.0.2
```

把部署 `.env` 中的 `CFHOST_IMAGE` 改为所需标签。默认 `cfhost`、`cfhost-amd64` 和兼容标签 `qnap-amd64` 会随主分支更新。需要锁定版本时，请使用固定标签。

先备份数据目录，然后在项目目录运行：

```bash
sudo docker compose --env-file .env -f compose.yaml pull
sudo docker compose --env-file .env -f compose.yaml up -d
```

QNAP 单文件模式使用 `compose-amd64.yaml`，父目录模式使用 `compose-hosts-recovery.yaml`。图形项目在原应用中沿用所选部署模式更新镜像，保留原网络与数据目录。容器重建后核对 Hosts 绑定和依赖应用的解析。仅执行 `docker pull` 不会替换正在运行的容器。

数据与状态保存在 `/data` 对应的 NAS 挂载目录。保留挂载目录并不会免除备份需求；不要删除包含数据的图形项目目录。恢复旧版本时还需要与旧版本匹配的数据备份，本项目不保证跨版本降级兼容。

---

# 常用路径与端口

| 项目 | 默认值 |
| --- | --- |
| WebUI | `http://NAS-IP:9876` |
| 容器监听端口 | `8080` |
| QNAP 数据目录 | `/share/Container/cfhost/data` |
| 容器数据目录 | `/data` |
| NAS 宿主机 Hosts | `/etc/hosts` |
| 容器 Hosts 挂载 | `/host/etc/hosts` |
| 手工 Tracker 样本 | `/data/tracker-samples.tsv` |
| 自动 Tracker 样本 | `/data/tracker-samples.auto.tsv` |
| GitHub Token | `/data/github-token` |
| IPv4 IP 池 | `/app/ip.txt` |
| IPv6 IP 池 | `/app/ipv6.txt` |

---

# 架构

上游 CFST 核心保持在：

```text
main.go
task/
utils/
```

CFHost 服务：

```text
cmd/cfhost/
```

WebUI 品牌资源：

```text
cmd/cfhost/web/assets/cfhost-logo.svg  # 浏览器与界面使用的矢量图标
cmd/cfhost/web/assets/cfhost-logo.png  # Apple touch icon 的透明 PNG 兼容资源
```

矢量图用于浏览器标签页、启动画面、左侧品牌区与本 README；PNG 仅作 Apple touch icon 兼容资源。

镜像中包含两个程序：

```text
/app/cfst
/app/cfhost
```

WebUI 由 Go `embed.FS` 直接打包，不需要 Vue / Node / Nginx 等额外运行时。

---

# 与 CloudflareSpeedTest 的关系

本项目保留 CloudflareSpeedTest 作为候选 IP 测速核心，并在其之上增加 NAS 场景的域名验证、Repair、Hosts、Tracker 和 WebUI 服务层。

上游项目：

[https://github.com/XIU2/CloudflareSpeedTest](https://github.com/XIU2/CloudflareSpeedTest)

---

# License

本项目继承上游 CloudflareSpeedTest，使用 GNU GPL v3。

MoviePilot-Frontend 的视觉语言被用于 WebUI 设计参考；相关 MIT License 说明见：

```text
THIRD_PARTY_NOTICES.md
```
