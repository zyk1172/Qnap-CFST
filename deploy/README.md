# NAS 通用部署说明

> **验证范围：尚未在真实群晖或飞牛设备上运行过 CFHost，也未实测其图形安装界面。** 已在 Linux amd64 Docker 环境校验部署配置、容器运行、Hosts 写入和数据持久化；ARM64 二进制已交叉编译。多架构镜像构建与 NAS 实机验证是不同层级的检查，具体机型、系统版本、权限与重启后的行为仍需使用者确认。

CFHost 的程序、WebUI、配置格式和数据文件在各 NAS 上通用。平台适配提供不同的安装入口和数据路径，无需修改测速、域名验证或 Hosts 管理逻辑。

## 选择平台与镜像

| 平台 | 安装说明 | Compose |
| --- | --- | --- |
| 威联通 QNAP x86_64 | [Container Station](qnap/README-amd64.md) | [专用 amd64](qnap/compose-amd64.yaml) |
| 威联通 QNAP amd64 / arm64 | 数据目录默认 `/share/Container/cfhost/data`，按实际共享文件夹调整 | [多架构](qnap/compose.yaml) |
| 威联通 QNAP 父目录恢复模式 | 宿主机替换 Hosts 后恢复 CFHost 规则。需要父目录写权限和原有 `/data` | [恢复模式](qnap/compose-hosts-recovery.yaml) · [启用与验证](qnap/README-amd64.md#可选目录挂载) |
| 群晖 Synology | [Container Manager](synology/README.md) | [群晖配置](synology/compose.yaml) |
| 飞牛 fnOS | [Docker 应用 / SSH](fnos/README.md) | [飞牛配置](fnos/compose.yaml) |
| 其他 Linux NAS | [Docker Compose](generic/README.md) | [通用配置](generic/compose.yaml) |

多架构镜像为 `ghcr.io/zyk1172/qnap-cfst:cfhost`，包含 `linux/amd64` 与 `linux/arm64`。名称保留 `qnap-cfst`，群晖、飞牛同样使用这个镜像。无需指定 `platform`；Docker 自动匹配宿主机架构。主分支合并后由 GitHub Actions 更新镜像。

正式版 **1.0.2** 的固定多架构镜像为 `ghcr.io/zyk1172/qnap-cfst:cfhost-v1.0.2`，固定 amd64 镜像为 `ghcr.io/zyk1172/qnap-cfst:cfhost-amd64-v1.0.2`。将 `CFHOST_IMAGE` 改成固定版本可避免跟随主分支更新；默认 `cfhost` / `cfhost-amd64` 标签持续更新。镜像以发布工作流成功推送后的结果为准。如果拉取提示 `not found`，检查该工作流及 GHCR Package 的访问权限。也可在 NAS 上检出本项目源码，在仓库根目录执行 `sudo docker build -t cfhost:local .`，再将部署 `.env` 中的 `CFHOST_IMAGE` 设为 `cfhost:local`。从旧版本升级前，请核对 [1.0.2 的 Hosts 挂载要求](../docs/releases/1.0.2.md#从-101-升级)。

SSH 下可用 `uname -m` 检查：`x86_64` 对应 `amd64`，`aarch64` / `arm64` 对应 `arm64`。没有 Docker 套件的群晖机型、32 位 `armv7l` 和非 Linux 容器环境不在当前适配范围。

新平台配置使用 Compose 的长格式绑定挂载。Hosts 源文件必须存在，`create_host_path: false` 会阻止路径拼错时自动创建目录。如果容器应用报该字段不支持，请更新容器应用或使用支持此字段的 Docker Compose v2。

## 从镜像创建或升级容器

优先导入上表对应的新版 Compose。通过 NAS 图形界面手动创建容器时，按下表填写。方向为 **NAS 路径 → 容器路径**。

| 设置 | NAS 路径或端口 | 容器路径或端口 | 模式 |
| --- | --- | --- | --- |
| 持久化数据 | 原数据目录，QNAP 示例 `/share/Container/cfhost/data` | `/data` | 读写 |
| Hosts 写入 | `/etc/hosts` | `/host/etc/hosts` | 读写 |
| **Hosts 校验** | **`/etc`** | **`/host/etc-check`** | **只读** |
| WebUI | `9876` 或原端口 | `8080` | TCP |

设置容器环境变量 `HOSTS_PATH=/host/etc/hosts` 和 `HOSTS_VERIFY_PATH=/host/etc-check/hosts`。使用自定义 Hosts 文件时保留原写入源，并让只读校验路径指向同一份文件。Compose 中这两个挂载源分别由 `CFHOST_HOSTS_FILE` 和 `CFHOST_HOSTS_DIR` 控制，校验路径默认读取该目录下的 `hosts`。

以下命令适用于 QNAP x86_64 首次安装。其他 NAS 可改用多架构标签 `cfhost`，并替换数据目录。

```sh
mkdir -p /share/Container/cfhost/data
docker run -d --name cfhost --restart unless-stopped \
  -p 9876:8080 \
  -e HOSTS_PATH=/host/etc/hosts \
  -e HOSTS_VERIFY_PATH=/host/etc-check/hosts \
  --mount type=bind,src=/share/Container/cfhost/data,dst=/data \
  --mount type=bind,src=/etc/hosts,dst=/host/etc/hosts \
  --mount type=bind,src=/etc,dst=/host/etc-check,readonly \
  ghcr.io/zyk1172/qnap-cfst:cfhost-amd64
```

升级现有容器时，保留原数据目录和所需自定义配置，用新版 Compose 或上表参数重建容器。单独执行 `docker pull` 或重启旧容器不会添加新挂载。重建后，在 WebUI 核对 Hosts 绑定状态。

滚动标签 `cfhost` 和 `cfhost-amd64` 另有两个可选功能。

| 功能 | 手动创建时的额外配置 |
| --- | --- |
| 系统替换 Hosts 文件后自动恢复 | 将单文件读写挂载替换为 `/etc → /host/etc` 读写挂载，保留 `/etc → /host/etc-check` 只读挂载和原 `/data`。设置 `CFHOST_HOST_DIRECTORY=1`，在 WebUI 开启自动应用并确认存在已应用的映射备份。该模式允许 CFHost 写入整个宿主机 `/etc`。 [QNAP 完整步骤](qnap/README-amd64.md#可选目录挂载) |
| 同步其他容器的 Hosts | 添加 `/var/run/docker.sock → /var/run/docker.sock`，设置 `CFHOST_DOCKER_TARGETS=1`，重建后在 WebUI 选择目标。Docker socket 具有宿主机管理权限。启用前须限制 WebUI 访问。 |

## 路径、端口和权限

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `CFHOST_IMAGE` | 镜像名，可改为固定版本标签 | `ghcr.io/zyk1172/qnap-cfst:cfhost` |
| `CFHOST_PORT` | NAS 上的 WebUI 端口 | `9876` |
| `CFHOST_DATA_DIR` | NAS 上持久化配置、状态、历史和备份的目录 | 见各平台配置 |
| `CFHOST_HOSTS_FILE` | 单文件模式下 NAS 上待管理的 Hosts 文件 | `/etc/hosts` |
| `CFHOST_HOSTS_DIR` | 绑定到 `/host/etc-check` 的只读校验目录，父目录恢复模式也将它读写挂载到 `/host/etc` | `/etc` |
| `TZ` | 时区 | `Asia/Shanghai` |

复制平台目录的 `.env.example` 为 `.env` 后修改。CLI 命令均显式传入 `--env-file .env`。图形界面上传 YAML 时，还需把 `.env` 放在项目工作目录；若界面不读取 `.env`，直接把 YAML 中的 `${变量:-默认值}` 替换为实际值。

`./data` 相对于 Compose 文件所在目录解析。图形界面部署建议填 NAS 的绝对路径，避免应用重新保存项目时改变数据位置。群晖默认 `/volume1/docker/cfhost/data` 只是示例，使用其他存储卷或共享文件夹时务必调整。

容器应用需要能够读写数据目录及选定的 Hosts 文件。镜像默认以 root 运行，以便管理宿主机 Hosts；无需开启 privileged 或 host 网络。若有写入权限错误，请检查共享文件夹 ACL、挂载是否只读以及容器应用的访问限制。NAS 防火墙需允许局域网访问所选 WebUI 端口。

## Hosts 生效范围

默认把 NAS 的 `/etc/hosts` 绑定到容器的 `/host/etc/hosts`，WebUI 中的 Hosts 路径保持 `/host/etc/hosts`。CFHost 写前备份原文件，原地更新并保留非受管内容，因此改动作用于 NAS 本机通过系统解析器进行的域名解析。

**同一台 NAS 上的其他 Docker 容器不会自动继承宿主机 `/etc/hosts`。** 下载器运行在容器中时，需要单独配置其解析方式。修改下载器 RPC 地址只能让 CFHost 连接下载器，并不会改变下载器的 DNS。

需要 NAS 和容器共用一份 Hosts 时，统一使用 NAS 的 `/etc/hosts`：

1. CFHost 内部路径使用 `/host/etc/hosts`，宿主机 `/etc` 只读挂到 `/host/etc-check` 以核对当前文件身份。默认通过 `CFHOST_HOSTS_FILE=/etc/hosts` 写入，QNAP 父目录模式通过 `/host/etc` 写入同一文件。
2. 在下载器等消费者中把宿主机 `/etc/hosts` 只读绑定到所需位置，通常为容器 `/etc/hosts`。只让 CFHost 对这一文件有写入权限，不另建消费者副本。
3. 先确认镜像允许共享 Hosts，并保留它所需的 localhost、主机名和 NAS 原有非受管记录；此方式会接管消费者容器的 Hosts 文件。
4. NAS 网络服务替换文件后，先核对 CFHost 与各消费者的设备号和 inode。对仍持有旧文件的容器，停止并启动后复核。如果停启未刷新绑定，按原配置重新创建受影响容器，再检查实际解析。使用独立 DNS 或 DoH 的应用还需核对其解析方式。

新安装默认关闭自动 Repair 和自动应用。先保存域名、执行一次维护 / Full Optimize，确认映射，再手动应用 Hosts；按需开启自动化。恢复已有数据目录会沿用原有开关。

NAS 重启、升级或网络变更后可能重新生成系统 Hosts。QNAP 父目录模式会读取当前文件，从原 `/data` 恢复 CFHost 受管区块。若规则没有恢复，先检查自动应用、持久化备份和维护状态。使用单文件挂载时，先确认绑定已指向当前文件，必要时再在 WebUI 应用规则。 [QNAP 恢复验证](qnap/README-amd64.md#可选目录挂载)

### CFHost 更新成功，但下载器仍看到旧 Hosts

文件绑定挂载持有的是当时的文件。宿主机用临时文件加 `mv` 等方式替换 `/etc/hosts` 后，已经运行的下载器仍可能挂在被删除的旧文件上；即使源路径还写着 `/etc/hosts`，也不会自动切换到新文件。原地写入只能更新持有同一个 inode 的容器。

CFHost 的 `HOSTS_VERIFY_PATH` 只校验自己的绑定与当前宿主机文件，不覆盖 Transmission、代理或其他消费者。因此 CFHost 健康、页面映射已更新，不能作为下游绑定已更新的证据。可以只读核对：

```sh
stat -c '%d:%i links=%h' /etc/hosts
docker exec cfhost stat -c '%d:%i links=%h' /host/etc/hosts /host/etc-check/hosts
docker exec transmission stat -c '%d:%i links=%h' /etc/hosts
docker exec transmission awk '$5=="/etc/hosts" {print}' /proc/self/mountinfo
```

比较设备号和 inode。若下载器的硬链接数为 0，或 mountinfo 中的源包含 `deleted`，说明它持有已删除的旧文件。先保留原配置并重新建立受影响容器的绑定，再核对 inode、目标域名解析和真实 Tracker 汇报。更换 CFHost 镜像不会刷新其他容器的挂载。

此方案始终以 NAS `/etc/hosts` 为唯一生效文件。发生绑定漂移时修复绑定，不创建另一份活跃 Hosts，也不把整个宿主机 `/etc` 覆盖到下载器的 `/etc`。CFHost 的写前备份只用于回滚，不作为任何服务的解析来源。

CFHost 在维护前检查目标；绑定、受管标记或写入权限异常时暂停自动网络任务，仅在本地按 5、10、20、30 分钟逐步复查，重启后保留暂停。修复绑定后自动恢复，或手动 Repair 立即检查；不会重置测速预算或站点退避。如果文件在探测后才被替换，已完成的失败计数和退避仍保存，但未应用的候选不会作为当前健康映射展示。CFHost 无法自行刷新其他容器的绑定，仍需核对每个消费者。

## 下载器设置

Transmission / qBittorrent 的 RPC URL 通常使用 `http://NAS局域网IP:已发布端口/...`。bridge 网络中的 `127.0.0.1` 指向 CFHost 容器自身。若通过容器服务名连接下载器，需让两个容器加入同一个 Docker 网络；各自独立项目的默认网络不能直接互通服务名。

按下载器要求配置 RPC 认证与访问白名单。密码输入框会遮罩显示。自动样本发现只读取已完成任务的 hash 和 Tracker URL；真实 announce 与 keepalive 按相应设置执行。

## 检查、更新与迁移

在保存 Compose 和 `.env` 的目录执行：

```bash
sudo docker compose --env-file .env -f compose.yaml config
sudo docker compose --env-file .env -f compose.yaml up -d
sudo docker compose --env-file .env -f compose.yaml ps
sudo docker compose --env-file .env -f compose.yaml logs --tail=100 cfhost
```

访问 `http://NAS局域网IP:9876`，健康检查地址是 `/healthz`。开启自动应用或 GitHub 同步时，Hosts 预检异常或维护暂停会返回 503。确认 `/data/config.json` 出现在指定的数据目录，并在重建后核对 Hosts 绑定与业务解析。

更新时先备份数据目录，然后：

```bash
sudo docker compose --env-file .env -f compose.yaml pull
sudo docker compose --env-file .env -f compose.yaml up -d
```

使用 QNAP 父目录恢复模式时，两条更新命令都用 `-f compose-hosts-recovery.yaml`，并保留原项目的网络和数据目录。群晖在删除项目时可能一并删除项目目录，备份应放在项目目录外。跨 NAS 迁移时，停止旧实例后复制整个数据目录，修改新设备的挂载源路径。配置里的 Hosts 路径仍使用 `/host/etc/hosts`，下载器 URL 按新设备地址调整。旧实例和新实例应依次切换，确保同一 Hosts 文件只有一个 CFHost 实例写入。
