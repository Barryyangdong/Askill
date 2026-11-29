# 用手机流量打开短线王

用户要在外面看电脑上的工作台时，由 WorkBuddy 在电脑上运行以下流程。Cloudflare Quick Tunnel 会给这次会话分配临时 HTTPS 地址，无需公网 IP 或 Cloudflare 账号。电脑和工作台在使用期间都要保持在线。[Cloudflare Quick Tunnel 说明](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 开启

1. 按[本机部署流程](deployment.md)定位用户的项目，先用下文的 `--status` 查询。状态为 `running` 时直接返回现有链接；为 `starting` 时等待并复查。需要新建时，启动或复用本机工作台，记下源码绝对路径、选定的 Node 和实际的本机页面地址。首次开启手机访问，或前端源码更新后，在该项目的 `desktop` 目录运行 `npm run build`。构建成功后使用生成的页面。
2. 运行 `cloudflared --version`。机器尚无客户端时，按操作系统安装官方发行版，再在本次进程的 PATH 中加入可执行文件所在目录。Windows 使用官方页面链接的安装包或可执行文件（命名为 `cloudflared.exe`），macOS 可用 `brew install cloudflared`，Linux 使用 Cloudflare 的软件源。确认可执行后继续。[cloudflared 官方下载](https://developers.cloudflare.com/tunnel/downloads/)
3. 用能在本次聊天回复后继续运行的进程会话执行下列命令。Windows PowerShell 用 `&` 调用带引号的 Node 路径。

   ```text
   "<node>" "<Skill目录>/scripts/remote.mjs" --repo "<项目绝对路径>" --ui-url "<当前项目本机页面地址>"
   ```

4. 等启动器返回本次完整的 `https://….trycloudflare.com/?access=…` 地址，再把链接交给用户本人。让用户用手机浏览器打开，首次访问后口令会从地址栏移除。拿到完整链接的人可以进入这套工作台，请勿把它写入共享日志。出现错误时保留具体原因；手机蜂窝网络的实测结果以手机实际打开为准。

## 查链接与关闭

在同一台电脑上执行相应命令。查链接和停止都只需要指定项目。

```text
"<node>" "<Skill目录>/scripts/remote.mjs" --repo "<项目绝对路径>" --status
"<node>" "<Skill目录>/scripts/remote.mjs" --repo "<项目绝对路径>" --stop
```

工作台可以继续在电脑上使用。下一次开启穿透时，把新生成的完整链接交给用户。机器休眠或隧道进程退出后，旧链接可能失效。

## 手机端使用范围

手机浏览器首次进入时有自己的浏览器设置。WorkBuddy 的安装路径、机器凭据和比赛浏览器管理在电脑上配置。快速隧道适合临时访问，Cloudflare 当前不支持在快速隧道上传输 SSE 事件流。[服务限制](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/#limitations)
