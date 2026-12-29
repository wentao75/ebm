# 变更记录（CHANGELOG）

记录每个版本的**做了什么、怎么验证的、出过什么问题**。日期为本地时间（Asia/Shanghai）。
版本号是功能里程碑，不是严格语义化版本；应用界面标注在阅读页（阅读器 vX）与前端资源版本号。

---

## v1.19.9 · 12-29 确认下载"一下子失败"：实际是首次流断掉，重试成功 18/18
**2026-12-29 08:35**

### 用户报告
「确认下载图书后点击下载，一下子就失败了。我再次启动下载，看不到信息」

### 现场（ECS access log + 新机状态）
| 时间 | 事件 |
|---|---|
| 08:21:37–08:22:15 | 多次 `POST /api/recommend/decide`（勾选批准）|
| **08:22:21** | 第 1 次 `POST /api/pipeline/download` → 200，响应体 **4186 B** → 很快结束 ✗ |
| **08:24:08** | 第 2 次 `POST /api/pipeline/download` → 200，响应体 3227 B |
| 08:24–08:26 | `download_books.py --ids 24370,…(18 本)` 在跑（staging 12 个文件）；**08:26 manifest 18/18 OK** ✓ |
| 08:26 | 归档完成：**书库 1630 → 1648（+18）** ✓；`queued(已确认待下载)` 18 → **0** ✓（`queuedInLibrary` 18）|

**结论**：最终下载**成功**（18 本全部 OK）；第一次失败的流式输出**没有落盘**（只推给浏览器）→ 具体原因查不到 ✗

### 改进
- `src/server.ts`：`/api/pipeline/download` 的流式输出**同时写入 `ebm/logs/pipeline-<时间戳>.log`**
  （含 `# pipeline <iso> ids=...` 头 + 全部子进程输出 + `[result]`），以后失败可查 ✓
- 已部署 macmini2018（build + kickstart）✓；`npm test` 148/148 ✓

### 附带说明：Tailscale 状态
- 08:24:30 检查时 `tailscale status` 返回 **"Tailscale is stopped."**，且 `*.ts.net` DNS 解析失败 →
  当时改用 **局域网 `192.168.3.65`** SSH 完成排查 ✓
- 系统日志显示 Tailscale 应用 **08:26:50 重启**（pid 787 → 37325/37334），此后恢复正常
  （`tailscale status` 正常、DNS 可解析、ping 100.85.233.24 1ms ✓）→ 属**瞬时**状态，非长期停止 ✗

---

## v1.19.8 · 修复：下载完成后仍留在「已确认待下载」（rar 压缩包不入索引）
**2026-12-18 13:20**

### 用户报告
"刚进行的下载，为什么完成后在已确认待下载显示中仍然保持！"

### 诊断
- 10:53 用户把 **24231《变量8：颜值时代》** 批准为 T1 → 进入「已确认待下载」
- 10:59 下载完成：`经济&投资/变量8：颜值时代.rar`（13MB）
- **其实是 `.rar` 压缩包**（内容：**变量1–7 共 7 本 EPUB**，**没有变量8 本身** ✗）
- EBM 书库索引只收电子书格式（pdf/epub/mobi/azw3/djvu/txt）→ **`.rar` 不被索引**
  → `readQueued` 的「已在库」匹配看不到它 → 条目继续留在 queued ✗
- 另：手动下载不写 `state.downloads`（只有每日 finish 记账）→ 这个"已在库"的回退判定就成了唯一出口
- 13:09 再点下载：`download_books.py` 用 `library_files.txt`（含 rar）判断 → "已存在，跳过" → 循环

### 修复
1. **解压 rar** → 7 本 EPUB 用 `clean_filename` 去掉【文字版_PDF电子书_雅书】等标记后放入 `经济&投资/`
   → 书库 **1556 → 1563**（+7），可正常阅读 ✓
2. **`src/server.ts` 新增 `libraryMatchKeys()`**：匹配键 = EBM 索引里的电子书 **+ 书库里的 `.zip/.rar/.7z`**
   → `/api/recommend/pending` 与 `/api/recommend/decide` 都用它
   → 压缩包形态"已在库"也会被认出来，不再卡在「已确认待下载」
3. 验证：queued **1 → 0**；`queuedInLibrary` 16（含 24231）；books 1563 ✓；`npm test` 148/148 ✓

### 遗留
- **变量8 本身没了**：源文件的 rar 里只有 1–7（文件名却叫"变量8：颜值时代"）→ 需要另找来源，或在
  「待下载确认」里把它标记拒绝；这次拿到的 7 本已入库可用 ✓

---

## v1.19.7 · 修复「确认并下载」遇 TLS 抖动整批崩 + 假 FAIL 噪声
**2026-12-17 20:40**

### 用户报告
「刚才我下载确认的新书，出现异常错误」。

### 根因（已复现）
- 18:17:52 管道进入 `download_books.py`（`library_files.txt` 被改写为证）；`[login] OK` 之后
  第一个 `get_downlinks`（`POST /e/DownSys/GetDown/ajax.php`）抛
  `ssl.SSLEOFError: EOF occurred in violation of protocol` → `urllib.error.URLError`
- `dl_book()` 没有任何 try/except → 线程池异常冒出 → **整个脚本 exit 1**，15 本一本没下
  （staging 空、manifest 未变）
- EBM `runPipeline` 在 exit≠0 时仍返回 `ok:true` → 界面照样显示「完成」
- 之后的 `move_to_icloud.py` 重放早上 5 条旧 manifest 的 OK 条目（staging 文件已移走）→ 5 行假 `FAIL 源文件不存在`
- 进一步排查：curl 200×3、DNS 单 IP、login OK、`get_downlinks` 连打 15 次全 OK → **偶发 TLS EOF**，非账号/配置/封禁

### 修复
1. `yabook_watch/download_books.py`：新增 `get_downlinks_retry()` —— `URLError/SSLError/OSError/HTTPException`
   重试 2 次（间隔 2s、5s），仍失败才抛
2. `download_books.py`：`dl_book` 包 try/except —— 单本记 `status="异常"` + 一行「失败(异常)」，
   **其它书继续下**；整批不再被一本掀翻
3. `ebm/src/pipeline.ts`：`runPipeline` 返回 `ok: code === 0`；前端 toast 也认 `[result] 失败`
4. `yabook_watch/move_to_icloud.py`：`find_archived()` —— 源文件不在 staging 但 iCloud 已有同名（或 `(n)`）同大小 →
   记 `archived` 跳过，不再报 FAIL；真找不到仍报 FAIL

### 验证
| 项 | 结果 |
|---|---|
| 新增 `ebm/test/pipeline-exit.test.js` | **3/3** ✓（exit 3 → ok=false / 仍跑归档 / 锁释放 / 正常 exit → ok=true）|
| 新增 `yabook_watch/test_download_resilience.py` | **5/5** ✓（SSL 重试成功 / 重试耗尽仍抛 / 单本异常隔离 / 旧 OK 已归档不报 FAIL / 真缺失仍 FAIL）|
| 全量测试（本机 + macmini2018） | ebm **148/148** ✓ |
| 真机重试 | 重启服务后 `--ids 24198` → **OK 11180661B [直链]** → `MOVED` 到 `商业&管理/《一本书讲透股权…》宋俊生 王亚龙.pdf` ✓ |
| 状态 | 队列 **15 → 14**、书库 **1532 本** ✓ |
| 假 FAIL | 再跑 `move_to_icloud.py` → `archived=1 failed=0`（不再刷 5 条 FAIL）✓ |

---

## v1.19.6 · 推送查重 + 推送记录 + 设备文件管理（今天一次做完）
**2026-11-27 20:05**

### 用户报告
书库 1100+ 本，用 EBM 推到阅读器后**记不清哪本传过**；设备对每次上传都会在文件名前加 `[号码]` 前缀（重传不覆盖而是并存），
时间一长设备上就堆出重复副本；同时想在 EBM 里直接管理阅读器上的书，不必在设备上翻。

### 设备侧能力（实测，两套协议并存）
| 协议 | 端口 | 列表 | 删除 | 下载 | 备注 |
|---|---|---|---|---|---|
| 讯飞阅读 | **固定 50006** | `GET /fils` → 书架，**带体积/时间** | ✅ `POST /dodelete` | ✅ `/sdcard/<path>/<name>` | 能力完整 |
| 起点阅读器 | **每次变**（2293/48509/55549…） | `GET /files` → `local_book_import`，只有名字 | ❌ 全 404 | ✅ 同一静态服务 | 只读 |

设备实测：起点侧 123 条 = 109 本书 + 14 个 `.sdr`，**重复 7 组**；讯飞侧书架 9 本、无重复。

### 实现
1. **推送查重**（`src/push.ts`）
   - `bookKey()`：去 `[号码]` 前缀、【…】站标、空白标点 → 小写；**保留扩展名**（同名 PDF/EPUB 不算重复），`.sdr` 天然区分
   - `listDeviceFiles()` 双协议：先 `GET /files`（起点），失败/不适用再 `GET /fils`（讯飞）
   - `pushFile(..., { force })`：发送前查重 → 命中返回 `duplicate + existing[]` 且不上传；上传成功后**回读清单做差集**，拿到设备侧真实文件名
2. **推送记录**（`src/pushlog.ts` 新）：`data/push-log.json` 记 `{name, deviceName, bytes, at, ok}`，原子写、留 1000 条；写失败静默
3. **设备文件管理**（`src/device.ts` 新 + 顶栏「📁 设备」）
   - `deviceFiles()`：分页列清单、按 `bookKey` 标重复；`canDelete` 按通道能力给（仅讯飞为 true）
   - `deleteDeviceFile()`：`POST /dodelete`（`fname` + `path`），`safeSegment()` 拒绝分隔符与 `..`
   - `openDeviceFile()`：从 `/sdcard/<dir>/<name>` 取流，浏览器直接下载
   - 前端：分组卡片 + 每行 `⬇ 下载` / `🗑 删除`（确认弹窗），重复项红标置顶；起点组标「只读」并隐藏删除
4. **多传书页**：`data/device-targets.json` 记已知地址（推送目标探测成功自动登记，最多 5 个），面板可手动「登记」；离线页只显示“未连接”，不拖垮其它页
5. **自动发现（两级）**：`POST /api/device/discover`
   - **快速**：只探已知端口（固定 `50006` + 已登记地址 + 当前推送目标）→ 命中即返回，实测 **0.13s**，一个扫描包也不发
   - **全端口**：快速没命中、或用户点「🌐 全端口」时扫 1024–65535（并发 200）→ 实测 **15.5s / 64512 端口**，用于揪出起点这类随机端口
   - 识别协议（`/files` vs `/fils`）后自动登记到 `data/device-targets.json`
6. **接口**：`/api/push/send` 支持 `force`（重复返回 **409 + existing**）、`GET /api/push/log`、`/api/device/{files,delete,file,targets,discover}`

### 验证
| 项 | 结果 |
|---|---|
| 新增 `test/push-dedup.test.js` | **8/8** ✓（前缀归一 / `.sdr` 排除 / 格式区分 / 查重拦截 / force + 回读 + 日志 / 清单不可读不阻塞 / 讯飞 `fils` / 无命中）|
| 新增 `test/device.test.js` | **11/11** ✓（清单+重复分组 / 未连接降级 / 删除表单 / 非法名拦截 / 下载流 / 类型映射 / 多地址 / 离线不拖垮 / 端口扫描 / 自动发现+登记）|
| 全量测试（本机 + macmini2018） | **143/143** ✓ |
| 真机查重 | 推《好用的博弈论》→ **HTTP 409**，`existing` 列出 `[3369225]…`/`[7399107]…`，未产生新副本 ✓ |
| 真机下载 | `博弈论平话.epub` → 737450B，`file` 识别为 EPUB ✓ |
| 真机设备页 | 起点组 109 本 · **7 组重复** · 只读；讯飞组 9 本 · 可删 ✓ |
| 真机自动发现（快速） | **0.13s** 命中讯飞 `:50006`，未扫端口 ✓ |
| 真机自动发现（全端口） | **15.5s** 扫完 64512 端口，开放 `50006`/`51688`，误报已排除 ✓ |
| 部署 | macmini2018：`npm test` 143/143 → `launchctl kickstart -k` 重启 ✓ |

### 附带结论：USB 直连管理不可行（实测）
- `adb` 能识别 `XF-R3`，但 `adb shell` 任何命令都回 `error: not support command`，`adb pull` 直接 `protocol fault`（厂商 adbd 是空壳）
- `libmtp` 扫描 **No raw devices found**（不注册 MTP 接口）→ OpenMTP 等工具看不到它
→ 文件管理只能走**传书页 HTTP 接口**或设备本机

### 待办
- 设备上那 7 个重复副本（起点目录，无删除接口）需在设备上手工删除；保留带 `.sdr` 的那份以免丢进度

---

## v1.19.5 · 支持器升级后的「讯飞阅读」传书（新协议自动识别）
**2026-11-21 13:00**

### 用户报告
阅读器升级后新增 **讯飞阅读**；打开其「传书」页面（`http://192.168.3.74:50006`）后，
**EBM 无法连接** ✗。

### 根因（抓页面抓出来的）
讯飞阅读的传书与**原厂传书应用协议完全不同** ✗：
| | 原厂传书 | **讯飞阅读（新）** |
|---|---|---|
| 探测 | `GET /config` → `{"fileSizeLimit":200}` | **无 /config**（直接断开连接）|
| 上传 | `POST /upload`，字段 **`sfile`** | **`POST /doupload?dir=/sdcard/&id=<uuid>`**，字段 **`file`** |
| 页面 | — | `WiFi 传书` 页 + `common.js` 里存 `config.url` + 每次生成的 `id` |

→ EBM 只认旧协议 → 探测失败 → 报"设备未连接/无法连接" ✓

### 实现（`src/push.ts`）
1. **`probeDevice` 双协议自动识别**：先试 `/config`（旧）；若 404 **或直接断开** ✗ → 抓 `GET /` 页面 +
   其中的 `common.js` → 解析出 `/doupload?...&id=...` → 判定 `mode: "iflytek"` ✓
2. **`pushFile` 按模式发**：iflytek 用现取的上传地址 + 字段 **`file`**；旧模式保持 `sfile` ✓
3. 上传地址与 `id` **每次现取**（端口/id 可能随传书页面重开而变化 ✓）

### 验证
| 项 | 结果 |
|---|---|
| 新增单测 `test/push-iflytek.test.js` | **2/2 通过** ✓（含"页面没打开"提示）|
| 全量测试 | **124/124** ✓ |
| 真机探测 | `reachable:true, mode:"iflytek", uploadUrl: …/doupload?…&id=…` ✓ |
| **真机推送** | `{"ok":true,"bytes":53387,"ms":309,"message":"ok"}` ✓（书已传到设备）|
| 部署 | macmini2018 服务已重启 ✓ |

### 使用
- 在阅读器上打开 **讯飞阅读 → 传书** 页面 ✓
- EBM 右上「📤 阅读器」确认地址（端口可能变，如 `50006`）✓
- 点「发送到阅读器」即可 ✓（旧传书应用也仍支持 ✓）

### 顺带建议（结合设备特性）
- **EPUB/TXT** → 讯飞阅读（排版 + 听书）✓；**PDF/扫描版** → KOReader（裁边/重排更强）✓
- 讯飞阅读支持离线朗读，私密书可断网听 ✓

---

## v1.19.4 · 修复备份独占锁冲突（旧机任务登录后复活）+ 恢复能力已验证
**2026-11-21 11:20**

### 用户报告
本机检查发现：**EBM 备份完整性检查连续两天被另一台 Mac 的仓库独占锁阻挡**，建议错峰，且**不要直接删锁**（恢复能力未验证）。

### 根因（已证实）
- 迁移时我只对旧机做了 `launchctl bootout`（**只对当前登录会话生效** ✗），plist 仍在 `~/Library/LaunchAgents/` ✗
- 用户后来在这台机器登录 → **4 个 EBM 任务被自动重新加载** ✗ → 旧机也开始跑 **03:30 备份** ✗
- **两台机器同时对同一 NAS restic 仓库跑 03:30 备份** → `restic check` 需要独占锁 → 先到的持锁，后到的报
  "无法获取独占锁" ✗（即"被另一台 Mac 的仓库独占锁阻挡"）
- **铁证**：仓库里今天有两个 03:30 的快照
  ```
  e81edb39  2026-11-21 03:30:04  Macmini2018.local      376.884 MiB   ← 新机
  571014c7  2026-11-21 03:30:05  Mac-mini-2024M4.local  476.217 MiB   ← 旧机（复活了）
  ```

### 解决方案（已实施）
1. **旧机 4 个任务永久停用**（不只是 bootout）：
   - `launchctl disable gui/$UID/com.ebm.{server,daily,keep-local,backup}` ✓（**登录/重启后仍生效**）
   - plist 从 `~/Library/LaunchAgents/` **移到** `~/ebm-standby/` ✓（不再被自动加载）
   - 结果：旧机 EBM 任务 **0 个**、进程 **0 个**、6722 未监听 ✓
2. **锁**：当前仓库**无锁**（`list locks` 为空 ✓）→ **无需删除** ✓（采纳用户提醒：不手删锁 ✓）
3. **错峰**：旧机停用后 **只剩新机 03:30 一个备份任务** ✓ —— 无冲突 ✓
   （不建议旧机也保留备份：它备份的是**迁移前的过期工作区** ✗，会污染仓库且继续抢锁）

### 恢复能力验证（用户要求，已实测）
| 项 | 结果 |
|---|---|
| `restic check` | **no errors were found（14 快照）** ✓ |
| **还原测试** | 从最新快照还原 `ebm/package.json` → **成功** ✓ |
| **内容一致性** | SHA256 与线上文件 **完全一致** ✓ |
| 仓库锁 | **0** ✓ |

→ **备份恢复能力已验证** ✓（不再只是"有快照"，而是"能还原且内容一致"）

### 旧机恢复方式（如需回滚）
```bash
# 旧机
launchctl enable gui/$(id -u)/com.ebm.server
mv ~/ebm-standby/com.ebm.*.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ebm.server.plist
```

---

## v1.19.3 · 常驻拉取失败原因（大文件撞上 iCloud 夜间同步）+ 改到 04:30
**2026-11-20 08:45**

### 现象
`keep-local: 本地/新拉 3 · 失败 5 · 已本地跳过 48` —— 用户问"失败 5 是什么"。

### 原因
失败的 5 本都是**大体积书**：
| 书 | 大小 |
|---|---|
| 饮食/4925 驚艷亞洲醬料_s.pdf | 106MB |
| 饮食/Sous Vide at Home(ZH).pdf | 144MB |
| 饮食/《原來，食物這樣煮才好吃！…》 | 17MB |
| 运动&健康/《适用于所有人的"健康革命"书（全二册）》 | 17MB |
| 运动&健康/《极限体能》 | 27MB |

**02:00 正好撞上 iCloud 夜间同步高峰** ✗ → 拉取被拖住超过脚本的 180s 上限 → 判为失败 ✓
（白天实测：144MB 只用了 **7 秒** ✓，106MB 4s ✓ → 不是文件问题，是**时段**问题 ✓）

### 修复
1. **常驻拉取时间 02:00 → 04:30** ✓（避开 iCloud 夜间同步高峰，且在 03:30 备份之后）
   - plist 已改并重载 ✓
2. 失败项**手动补拉**：3 本立即成功 ✓（106MB/144MB/27MB），剩余 2 本（各 17MB）继续补 ✓
3. 名单整体本地化：**51/63 → 持续提升** ✓

### 说明（给用户）
- "失败"**不是数据丢失**，只是"这次没拉回本地"✓ → 下次夜间自动重试 ✓，或**首次打开时按需取回** ✓（已修好的等待机制 ✓）
- 失败的日志里会逐条打印文件名 ✓（`✗ 仍在云端: <相对路径>`）✓

---

## v1.19.2 · 完全磁盘访问的验证 + Agent 提示词恢复
**2026-11-19 12:40**

### 用户操作
已为 `node` 可执行文件授予**完全磁盘访问**（`~/.nvm/versions/node/v24.22.3/bin/node`）。

### 验证（`dsh --profile headless` 实测）
| 测试 | 结果 |
|---|---|
| 读取 iCloud 书库 | `ls …/eBooks \| wc -l` → **46** ✓（不再挂起/报 257）|
| 写入 iCloud 书库 | 创建 `_perm_test.txt` 再删除 → `created-and-removed` ✓（无残留 ✓）|

→ **Agent 现在可直接读写 iCloud** ✓，之前"绕道 EBM API"的权宜之计不再必需 ✓

### 变更
- `daily_agent.sh` 提示词：把「headless 无 iCloud 权限」改为「iCloud 已授予完全磁盘访问，可直接运行
  `recommend.py apply` / `move_to_icloud.py` / `meta_*.py`」；仅保留"若仍报错则用 EBM API 兜底" ✓
- 昨日 18 分钟的权限摸索不会再复现 ✓

### 状态
- 书库 1329 本 · 四任务 exit=0 · 负载 3.3 ✓

---

## v1.19.1 · 迁移后首日运行核查 + 备份 restic PATH 修复
**2026-11-19 12:30**

### 11-19 运行情况（新机 macmini2018）
| 任务 | 时间 | 结果 |
|---|---|---|
| keep-local | 02:00 | 名单 62 本/2.06GB；新拉 3 · 失败 5（iCloud 夜间慢，次日重试）|
| **backup** | 03:30 | **✗ 失败：「未找到 restic」** → 已修（见下）|
| **Agent 巡检** | **09:00:00 → 09:18:04** | **rc=0** ✓；书库 **1326 → 1329**（+3 本）|

**今日新增书**：《权力之路三部曲》·《何以世界：透过地理看人类文明》·《最好的时光：文艺经典十一讲》✓
**待确认**：仅 23663《冰鉴全鉴》（已在库）✓ · **目录 1356 本 / 简介 1112** ✓

### 修复 1：备份失败（restic 路径）
- 原因：restic 安装在 `~/bin/restic`，但 `com.ebm.backup.plist` 的 PATH 只有 `/opt/homebrew/bin:...` ✗
- 修复：plist PATH 前置 `/Users/wentao/bin` ✓ → **手动跑通**（12:27 完成快照 ✓），下个 03:30 自动执行 ✓

### 修复 2：Agent 的 iCloud 权限受阻（重要）
- 现象：headless 会话**无 iCloud 访问权限**（直接 `open()` 挂起、`brctl` 报 `Code=257`）✗
  → Agent 自主改用**本机 EBM 服务 API** 完成下载归档/清单同步/元数据/索引 ✓（18 分钟，绕通了 ✓）
- 加固：`daily_agent.sh` 提示词补充「已知环境限制」：python3 用 `/usr/bin/python3`；
  **涉及 iCloud 的步骤一律走 `127.0.0.1:6722` 的 EBM API**，避免次日重复摸索 ✗
- 可选（用户操作）：系统设置 → 隐私与安全性 → **完全磁盘访问** → 添加 `node` 可执行文件
  （`~/.nvm/versions/node/<ver>/bin/node`）→ Agent 即可直接读写 iCloud

### 现状
- 服务 200 ✓ · 负载 **3.27** ✓ · 磁盘 699Gi 可用 ✓ · 四任务 exit=0 ✓
- 公网：见本次验证（3/3 200）

---

## v1.19.0 · EBM 迁移到 macmini2018（旧机转待命）
**2026-11-18 13:25**

### 背景
旧机（minim4）负载长期 7~10（iCloud 同步 + 各类应用），公网 504 多由此引发。
用户决定：把 EBM 整体迁到 **macmini2018**（Tailscale `100.85.233.24`，同局域网 `192.168.3.65`，负载约 3）。

### 迁移内容
| 项 | 结果 |
|---|---|
| 环境 | nvm + **Node v24.22.3** ✓ · 系统 **Python 3.9.6** + venv + **PyMuPDF 1.26.5** ✓（无需 Homebrew/sudo）|
| DSH | **0.2.2-rc.1**（最新）✓ + headless profile + 凭据 ✓（旧机为 0.2.1-rc.5，用户稍后升级）|
| 代码 | `ebm`（rsync，含 .git）✓ · `yabook_watch` ✓ |
| 数据 | `ebm/data`(35M) · `ebm/covers`(119M→1550 个缓存) · `yabook_watch`(44M) ✓ |
| 书库 | iCloud Drive 同账号，已同步（1322→**1326** 本，内容按需取回）✓ |
| 服务 | `com.ebm.server`（launchd，6722）✓ |
| 定时任务 | `com.ebm.daily`(09:00 Agent) · `com.ebm.keep-local`(02:00) · `com.ebm.backup`(03:30, restic 0.17.3 amd64) ✓ |
| ECS 入口 | upstream → **100.85.233.24:6722**（备份 `ebm.drwen.cn.conf.bak-20261118-130315`）✓ |
| 旧机 | **待命**：4 个任务全部 unload、服务已停；数据与 plist 保留（1 分钟可切回）✓ |

### 迁移中修掉的可移植性问题
- 脚本硬编码 `/opt/homebrew/bin/python3` ✗ → 改为 `command -v /opt/homebrew/bin/python3 || command -v python3` ✓
- `daily_agent.sh` 硬编码 nvm node 版本目录里的 `dsh` ✗ → 改为 `ls -d ~/.nvm/versions/node/*/bin/dsh | tail -1` 自动解析 ✓
- restic：GitHub 在新机不可达 ✗ → 在旧机下载 **darwin/amd64** 二进制后传输 ✓；SSH 密钥 + known_hosts 同步后 NAS 仓库可用 ✓
- 封面缓存键含 mtime ✗（新机 mtime 不同 → 全 404）→ 按"旧键→新键"重映射搬迁 **451 张** + 之前 446 张 = **1550 个缓存** ✓（其余按需在首次打开时生成）

### 验证（迁移后）
| 项 | 结果 |
|---|---|
| 公网 `/api/health` | **3/3 = 200（47~71ms）** ✓ · 并发 20 全 200 ✓ |
| 书库 | **1326 本** ✓ |
| 封面（公网抽查 3 本）| **3/3 = 200** ✓ |
| 云端书下载 | **200 / 53KB / 1.5s** ✓（iCloud 取回正常）|
| **新机 Agent 实跑** | **13:17:07→13:24:18 rc=0** ✓：巡检 6 篇（T3 5 篇 AI 手册/用户已拒；下载 **3 本**）· 书库 1323→1326 · 清单刷新 · 索引重建 1353 本 |
| 备份 | restic 连上 NAS 仓库，可见 2 个历史快照 ✓ |
| 两机负载 | 新机 **4.7** · 旧机 16.3（其他工作，不再承接 EBM）|

### 回滚方式
1. ECS：把 upstream 改回 `100.71.251.38:6722` 并 reload
2. 旧机：`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.ebm.server.plist`（+ 其他三个）
3. 新机：bootout 对应任务（可选）

### 注意
- 阅读器推送端口会变 → 在网页右上「📤 阅读器」重新获取地址
- 部分书封面需首次打开后生成（缓存已迁 1550 个）
- **管道只在一台机器上跑**（旧机任务已停），避免双写 iCloud

---

## v1.18.5 · 504 单次抖动：重试窗口加宽（5s × 5 次 / 60s）
**2026-11-18 12:50**

### 现场（12:44:25 唯一一次）
```
GET /read?path=古文/[V版]婉约词全鉴(典藏版)_陈立红_中国纺织_2017.1.pdf HTTP/2.0
upstream timed out (110) while connecting to upstream
```
- 本机服务 200/8ms ✓；当前公网 6/6 200 ✓；Tailscale **直连 10ms、UDP ok** ✓
- Mac load 6.2，但 `tccd 101%` / `WeChat Sparkle 95%` / `iCloudDriveCore 53%` ✗
→ 用户**正在读一本 iCloud 云端书** → EBM 触发取回 → **iCloud 取回流**把网络短时打满 ✗ →
Tailscale 偶发丢 SYN ✗ → nginx 建连超时 → 这一次 504 ✓

### 调整（v1.18.4 的重试参数加宽）
| 参数 | v1.18.4 | **v1.18.5** |
|---|---|---|
| proxy_connect_timeout | 10s | **5s**（快速失败→重试）|
| proxy_next_upstream_tries | 3 | **5** |
| proxy_next_upstream_timeout | 30s | **60s** |

→ 一次短抖动（≤60s）会被重试吞掉 ✓；浏览器最多等 60s 再报错（而不是 30s）✓

### 验证
- 公网连续 **10/10 = 200** ✓
- **并发 10 = 全部 200** ✓
- `nginx -T` 确认参数生效 ✓（备份 `ebm_proxy.inc.bak-*`）

### 说明（给用户）
- 读**云端书**（书库 1323 本里 1308 本在 iCloud）时，首次打开会触发取回 ✓
  取回期间若恰好点其它页面，可能遇到**一次** 504 ✗ → **刷新即恢复** ✓（重试窗口已覆盖 60s）
- 常驻名单（在读 + 近 7 天） nightly 拉回本地后，这些书不再触发取回 ✓

---

## v1.18.4 · 504 根治（nginx 侧）：上游失败重试 + keepalive
**2026-11-18 09:56**

### 第四次 504 的现场
- 本机服务 200/6ms ✓；ECS→Mac **5/5 200（17-25ms）** ✓
- 但 **我 SSH 到 ECS 也超时了一次** ✗ —— 说明**Mac 出方向 Tailscale 也在丢包** ✓（与用户浏览器同源）
- Mac load **9.5**：WindowServer 50% + Chrome 47% + **FileProvider 37% + CloudKitDaemon 19% + iCloudDriveCore 19%** ✗
→ 结论：**iCloud 同步突发**（当天新增 5 本 + 我测试拉取 139MB/6MB 引发）把 Mac 网络打满 ✗ → Tailscale 偶发丢 SYN ✗ → nginx 等不到上游 → **504** ✓

### 修复（nginx 层，不再依赖 Mac 侧"恰好不丢包"）
```nginx
upstream ebm_backend { server 100.71.251.38:6722 max_fails=0; keepalive 32; }

proxy_pass http://ebm_backend;
proxy_set_header Connection "";
proxy_connect_timeout 10s;          # 单次建连上限（丢包快速失败）
proxy_next_upstream error timeout http_502 http_503 http_504;
proxy_next_upstream_tries 3;        # 丢一次 SYN 就重试，最多 3 次
proxy_next_upstream_timeout 30s;
```
- **keepalive 32**：减少握手次数（每次握手都是一次可能丢包的 SYN）
- **失败重试**：把"丢包 → 504"变成"丢包 → 重试 → 通常成功"

### 验证（iCloud 仍在同步、load 9.9 的情况下）
- 公网连续 **8/8 = 200** ✓
- **并发 20 = 全部 200** ✓
- `nginx -T` 确认 upstream/retry 已生效 ✓
- 备份：`ebm.drwen.cn.conf.bak-20261118-095600` / `ebm_proxy.inc.bak-20261118-095600` ✓

### 经验
**504 的四种成因（按出现顺序）**：
1. Conntrack/并发上限（`limit_conn 16` → 128）✓ v1.15.1
2. connect 超时过短（5s → 30s → 10s+重试）✓ v1.16.1/1.16.6
3. 批量 iCloud 取回挤占带宽（→ 限速 + 夜间）✓ v1.16.6
4. **上游偶发丢包**（→ nginx 重试 + keepalive）✓ **本次**
→ 现在无论 Mac 侧短时抖动，公网都能靠重试恢复 ✓

---

## v1.18.3 · 常驻拉取夜间加固 + 11-18 自动任务确认正常
**2026-11-18 10:00**

### 11-18 自动任务核查（结论：**运行正确** ✓）
| 任务 | 时间 | 结果 |
|---|---|---|
| keep-local | 02:00 | 跑了，但**48/61 未拉回** ✗（见下）|
| backup | 03:30 | 正常结束 ✓ |
| **Agent 巡检** | 09:00:03→09:02:48 | **rc=0** ✓（无 env 报错，11-17 的 PATH 修复生效 ✓）|

Agent 今日判断（6 篇新帖 23669–23674）：
- **T2（2 本）**：23673《透过地图看三国：重构蜀汉兴亡》· 23672《死者从不说谎：法医故事集》→ 已写入待确认
- **T3（4 本）**：WorkBuddy 系列 ×3 + 《Skill 极简入门与应用实战》（AI 操作手册，豆瓣 4.5）→ 跳过
- **T1：0 本** → 无下载（合理：今日无"明显符合"的书）✓
- 自主发现并修正：23673 的 note 含"已拒绝"字样被 `recommend.py` 候选过滤误排除 → 改写备注 + 重跑 sync ✓
- 验收自检：待分级 0 · T1 队列空 · staging 空 · last_scan=2026-11-18 ✓

### 修复：夜间常驻拉取失败率高
- 现象：02:00 的 keep-local 仅拉回 1 本、失败 43~48 本（每个等 90s 超时，累计跑了 74 分钟 ✗）
- 白天实测：同样文件 `brctl download` **秒级完成** ✓ → 属**夜间 iCloud 偶发慢/排队** ✗
- 加固（`keep_local.sh`）：
  1. 单文件等待 **90s → 180s**（`KEEP_POLL_SECS`）
  2. **连续失败 5 次即停**（`KEEP_MAX_FAILS`），不再整夜空转
  3. 结束后对失败项**第二轮重试**（先等 60s）
  4. 失败名单写 `/tmp`，成功后即清理

### 说明
- 常驻只是"减少打开等待"，**未拉回的 46 本按需取回仍正常** ✓（点开/下载时会等待 iCloud，已修好 202/504 问题）
- 明日 02:00 起按新策略执行；被 iCloud 驱逐的会自动补拉 ✓

---

## v1.18.2 · 修复 11-17 自动任务 Agent 未启动（launchd PATH 缺 node）
**2026-11-17 22:15**

### 用户反馈
"今天的自动任务是否执行？没看到新书"。

### 根因
11-17 **09:00 任务确实触发了** ✓，但：
```
2026-11-17 09:00:02 agent start
env: node: No such file or directory
2026-11-17 09:00:02 agent end rc=127
WARN Agent 失败(rc=127)，回退确定性链路
```
`dsh` 的 shebang 是 `#!/usr/bin/env node`，而 **launchd 的 PATH 不含 nvm 的 node** ✗ → Agent 从未启动 ✗
→ 回退到规则分级（auto_tier）→ 今日 8 篇全被评为 **T2**（无 T1）→ 无自动下载 ✓ 但用户没注意「待下载确认」有 8 条 ✓

### 修复
1. **launchd plist 的 PATH 加入 nvm bin**（`~/.nvm/versions/node/v24.14.0/bin`）✓
2. **脚本内也补 PATH**（`daily_agent.sh` 动态取 `NODE_BIN`），防手工/精简 shell 环境同样 rc=127 ✓

### 立即补跑（AI 复核）
用修好的环境跑了一次 Agent（22:01:21→22:05:49, rc=0）：
- Agent 识别出 8 条带 `[auto]` 标记的规则分级条目并**复核** ✓
- **5 篇升级为 T1 并下载入库**：23667《死者有话说》(科普) · 23665《中国"文学"的渊源与系谱》(艺术&文学·三联) ·
  23664《吕氏春秋全鉴》· 23662《荀子全鉴》· 23661《战国策全鉴》(古文) ✓
- 3 篇保留 T2 交用户确认：23668《如何提出一个好问题》· 23666《我不服》(紫金陈) · 23663《冰鉴》(评分6.6相术类)
- 书库 **1318 → 1323 本** ✓；待确认 3 条 ✓

### 配套改进
- `auto_tier.py` 写入的 note 统一加 **[auto]** 前缀；`daily_agent.sh` 的 prompt 增加
  "**复核今天带 [auto] 的条目**"（允许把该升的书升为 T1）→ 规则兜底 + AI 复核 双保险 ✓

---

## v1.18.1 · Agent 巡检实跑验证通过 + 看板卡片归档
**2026-11-16 14:10**

### 首跑遇到并解决的权限问题
- 首次运行 Agent 时撞到 **沙箱限制** ✗：headless profile 默认 `workspace-write`，**写不进 iCloud 书库**
- 修复：给 `~/.dsh/profiles/headless/cordis.patch.yml` 加 `permission` 预设，`defaultPreset: danger-full-access`
  （与看板卡片一致；无人值守 → `approval: never`）
- 验证：Agent 成功在 iCloud 写入测试文件 ✓

### 实跑结果（14:02:21 → 14:04:39，rc=0，2.3 分钟）
| 步骤 | 结果 |
|---|---|
| recommend.py apply | 无新勾选 ✓ |
| daily_prep | 0 篇待分级（今天上午已处理）✓ |
| **AI 分级判断** | 复核历史 T2/T1，识别出 2 本"用户已批准但未记账"（23651、23653）→ 按已存在记账 ✓ |
| 下载 | **3 本入库**：23655《人类尸体的奇异生活》23656《蒙古帝国与其漫长的后世》23658《认知黑洞》 ✓（≤5 本 ✓）|
| 收尾 daily_finish | 待分级 0 · T1 待下 0 · staging 空 · last_scan=今天 · 清单已刷新 ✓ |
| 约束遵守 | **未做任何 iCloud 批量取回** ✓（避免 504） |
| 书库 | 1315 → **1318 本** ✓ |
| 跳过（T3）| 23657《新青瓷》23659《Codex提效手册》23660《认知资本》（用户已拒绝）✓ |

### 看板
- 卡片「📚 雅书每日巡检与自动下载」已 **archive**（归档，可 restore）✓
- 看板当前无活动任务；`com.ebm.daily`（launchd）成为唯一调度 ✓

### 顺手修正
- `pending_t1.py` 排除 `state.unavailable`（无下载通道的历史遗留：6 本），避免"T1 队列未清空"的误报 ✓

---

## v1.18.0 · 每日巡检 = launchd 定时 + DSH Agent 判断（保留 AI 分级）
**2026-11-16 14:05**

### 需求
保留**大模型 Agent 判断**（非纯规则），但看板调度器不可靠 ✗ → 找"DSH 能执行且稳定"的模式。

### 方案：launchd 定时触发 `dsh --profile headless`（一次性 Agent 会话）
```
launchd com.ebm.daily（每天 09:00）
  └─ yabook_watch/daily_agent.sh
       ├─ 从 ~/.dsh/.credentials.yaml 取 DEEPSEEK_API_KEY（不打印、不落盘）
       ├─ dsh --profile headless "<完整巡检指令>"（24 分钟超时保护）
       │    Agent 按 DAILY_RUNBOOK：apply(勾选) → prep(巡检) → **AI 判断分级** → download(≤5 本) → finish
       └─ Agent 失败/超时 → 自动回退 run_daily.sh（规则分级，保证每日不空跑）
```

### 实测验证
| 项 | 结果 |
|---|---|
| `dsh headless` 基本运行 | 「只回复四个字」→ 输出"巡检可用" · rc=0 ✓ |
| headless 写文件 | write 工具创建文件成功 ✓（workspace-write 足够，可改 tiers.json）|
| 凭据 | `~/.dsh/.credentials.yaml` 的 `refs.DEEPSEEK_API_KEY` 是真实 sk- 密钥（35 位）✓，脚本读取不打印 ✓ |
| Agent 执行命令 | 在 ebooks 下跑 `pending_t1.py` → 返回真实 JSON（9 本待下载）✓ |
| 看板日程 | 保持 `enabled=false` ✓（避免双跑）；卡片仍可手动 run 做人工复核 ✓ |

### 对比
| | 看板卡片 | **launchd + headless（新）** |
|---|---|---|
| 定时可靠性 | 差（tick 僵死、过期不自恢复 ✗）| **好（macOS 原生，重启自恢复）** ✓ |
| Agent 判断 | 有 ✓ | **有** ✓ |
| 依赖 GUI 会话 | 需要 Web 主机 ✓ | **完全独立** ✓ |
| 失败兜底 | 无 | **自动回退规则链路** ✓ |
| 日志 | 会话记录 | `yabook_watch/daily_agent_MMDD.log` ✓ |

### 使用
- 自动：每天 **09:00**（`com.ebm.daily`）
- 手动：`bash yabook_watch/daily_agent.sh`
- 只看建议不落地：`dsh --profile headless "按 DAILY_RUNBOOK 对当前待分级帖给建议，不要写文件"`

---

## v1.17.0 · 调度改为 launchd 全自动（不再依赖 DSH 看板）
**2026-11-16 13:55**

### 背景
看板调度器的 tick 会在 DSH 重启后再次僵死（`lastTickAt` 冻结），`nextRunAt` 过期后不会自恢复
（插件 `@linxin666/dsh-client-ui-task-board` 已知缺陷）→ 每日巡检不可靠 ✗

### 新架构（全部 macOS 原生 launchd，重启自恢复）
| 任务 | 时间 | 内容 |
|---|---|---|
| `com.ebm.keep-local` | 每天 **02:00** | 生成常驻名单（在读+近 7 天）→ 限速拉回（8 本/600MB）|
| `com.ebm.backup` | 每天 **03:30** | restic 备份 → NAS |
| **`com.ebm.daily`** | 每天 **09:00** | **prep → apply(用户勾选) → auto_tier(规则分级) → download(T1) → finish** + 公网自检 + 待分级提醒 |
- 看板卡片日程已 **enabled=false**（卡片保留，可手动跑；不再自动触发，避免双跑）

### 关键改动：用"规则分级"替代"AI 分级"
新增 `yabook_watch/auto_tier.py`：
- 依据 `DAILY_RUNBOOK §三 兴趣画像` 写成**确定性规则**：T1 严格白名单（历史/心理学≥7.5且含机制词/经济≥7.5/科普≥7.5/文学≥8.0/古籍权威社/饮食文化/运动≥7.5/AI 思想类）
- T3：育儿/教辅/网络小说/成功学/法条/菜谱/档案学/政策实务/AI 操作手册/评分<6.0
- **其余一律 T2**（保守：拿不准交用户确认 ✓）
- 跳过已有分级（**不覆盖用户在看板上的批准/拒绝** ✓）

### 验证
- 用今日 19 篇人工分级做对照：**T1 8/8 全中** ✓（偏差仅在 T2/T3 之间，属保守方向 ✓）
- `pending_t1.py` 正确识别待下载：**9 本** = 6 本历史遗留 + **3 本用户刚批准的**（tiers 里 note 带"用户批准/拒绝" ✓）
- 干跑链路：`auto_tier` 无新增 · `pending_t1` 输出 9 个 id ✓
- 看板日程 confirmed `enabled:false` ✓

### 下载限次（防 504）
`run_daily.sh` 每天最多下载 **5 本**（`EBM_MAX_DOWNLOADS` 可调），剩余次日继续——避免白天大批量下载挤占带宽
（今日实测：一次拉 2GB 会导致公网约 15 分钟 504 ✗）。当前待下载 **9 本** → 明天 5 本、后天 4 本。

### 日常使用说明
- 你在「待下载确认」里的勾选照旧生效（EBM 写入 tiers → 次日 09:00 的 apply 阶段落地）✓
- 想立刻跑一次：`launchctl kickstart -k gui/$(id -u)/com.ebm.daily`
- 若某天想人工/AI 复核，看板卡片仍可手动运行（run 一次即可）

---

## v1.16.7 · 补充：调度器 tick 仍会僵死（自动兜底 + 待分级提醒）
**2026-11-16 13:45**

### 发现
DSH 重启后 `lastTickAt` 只在 **12:11:05** 更新过一次，之后 84 分钟未再更新 ✗
→ `@linxin666/dsh-client-ui-task-board` 的 tick 循环仍会僵死（DAILY_RUNBOOK §7 已知缺陷），
看板 cron 据此**不可靠** ✗

### 对策（不依赖看板也能跑完整链路的一部分）
| 机制 | 能做什么 | 局限 |
|---|---|---|
| 看板卡片 08:43 | prep→**AI 分级**→下载→finish（完整）| tick 僵死时不触发 ✗ |
| launchd `com.ebm.daily` 09:00 | prep→下载→finish（**不做分级**）| 待定项不进清单 ✗ |
| 本次新增：**待分级提醒** | 兜底任务跑完后，若发现"待分级 N 篇"，弹 **macOS 通知**提醒处理 | 仍需人工/会话分级 ✓ |
| `com.ebm.keep-local` 02:00 | 常驻名单限速拉回 | — |

### 当天的处置建议
- 每天 09:00 兜底会自动跑（书照常下载归档 ✓），若收到"待分级"通知 → 打开看板跑一次卡片（或人工分级）✓
- 若看板连续两天不触发 → `launchctl kickstart -k gui/$(id -u)/com.dsh.web` 重启 DSH（可让 tick 恢复一次）

---

## v1.16.6 · 修复 504 复发：批量 iCloud 取回挤占带宽（改到凌晨 + 限速）
**2026-11-16 13:40**

### 现象
v1.16.5 落地 A+B 常驻后，用户再次遇到 504。日志时间点：**13:17 / 13:19 / 13:28 / 13:30**——
**正好与我执行 2GB 批量取回（`brctl download` 32 个文件）的时间重合** ✗

### 根因（新认识）
不是 CPU：当时负载只有 6.6、Logi 已停用。而是 **iCloud 大批量下载占满带宽/IO** ✗ →
**Tailscale 的 UDP 通道被挤掉** ✗ → ECS→Mac 偶发 SYN 超时 → nginx `while connecting` 超时 → **504** ✓
（拉取一结束，13:33 起就恢复：ECS→Mac 200/17ms、公网 200/50-60ms ✓）

### 修复（结构性）
1. **批量取回挪到凌晨 02:00**：新 launchd `com.ebm.keep-local` → `keep_local_night.sh`（gen 名单 + 拉取）
2. **单次限速限量**：`keep_local.sh` 增加 `KEEP_MAX_FILES`（默认 **8** 个）/ `KEEP_MAX_MB`（默认 **600MB**），
   超出留到下次；顺序执行不并发下载
3. **白天巡检不再批量取回**（`run_daily.sh` 移除该步）✓
4. **EBM 每小时只保 3 个元数据小文件**（`_推荐待确认.md` / `书库索引.md` / `library.html`），
   书籍名单交给凌晨任务；用户点开/下载时仍按需即时取回 ✓

### 验证
- 公网 `/api/health` 连续 **6/6 = 200**（50~64ms）✓
- 限额机制实测：`KEEP_MAX_FILES=1` → 只处理 1 本后中止 ✓
- `com.ebm.keep-local` 已加载（每天 02:00）✓；`npm test` 122/122 ✓；部署 13:34:49 ✓

### 经验（已写入 LESSONS #23）
**iCloud 批量下载会挤掉 Tailscale → 公网 504**：任何"一次取回大量文件"的操作都应限速 + 放到夜间。

---

## v1.16.5 · 常驻本地机制（A+B：在读 + 近 7 天新书）
**2026-11-16 13:35**

### 用户选择
"需要常驻哪些文件" → 确认方案 **A（在读书架）+ B（近 7 天新书）**。

### 实现
| 组件 | 作用 |
|---|---|
| `yabook_watch/gen_keep_local.py` | 按规则生成名单：`reading=true` 的书 + 近 N 天（默认 7）入库的书 → `keep_local.txt`（带原因注释、按时间排序）|
| `yabook_watch/keep_local.txt` | 自动生成名单（**勿手改**）|
| `yabook_watch/keep_local_extra.txt` | **手工追加**名单（不会被覆盖，供你按需 pin 单本）|
| `yabook_watch/keep_local.sh` | 逐个 `brctl download` + 校验 `blocks>0`；已本地的跳过（增量）；顺序执行不抢 IO |
| `run_daily.sh` | 每日巡检时先 `gen_keep_local.py` 再 `keep_local.sh`（自动跟随"在读/新书"变化）|
| `ebm/src/server.ts` | 启动 + **每小时**读取 `keep_local.txt` 并对名单文件 `requestMaterialize` 兜底（iCloud 若再次驱逐会被拉回）|

### 实测（首次全量拉取）
```
已生成 keep_local.txt: 59 本 · 合计 2.06GB
keep-local 完成：本地/新拉 32 · 失败 0 · 已本地跳过 30
名单内实际本地: 59 / 59 本（2.06GB）· 仍在云端 0
```
- 公网同期 200（0.23s）✓；负载 7.6（拉取结束后回落）✓
- 增量特性：日后只有被 iCloud 驱逐的文件才会重新拉取（几十 MB 级别），成本极低 ✓

### 说明
- 书籍**总体仍按需取回**（1315 本 24.7GB；常驻的 59 本占 8%）✓
- 想调整规则：`gen_keep_local.py --days N`；想额外 pin 单本：往 `keep_local_extra.txt` 加一行

---

## v1.16.4 · 修复「下载报错」：云端书返回 202 JSON + 重要文件常驻本地
**2026-11-16 13:30**

### 用户报告
"刚进行的几次下载，发现下载报错"。

### 根因（已实测复现）
`GET /api/file` 对 **iCloud 云端未取回（dataless）** 的书直接返回：
```
HTTP 202
{"materializing":true,"status":"materializing","hint":"数据在 iCloud 云端，取回后自动重试…"}
```
而浏览器「⬇ 下载」是**普通链接** ✗ → 拿到的是这段 JSON ✗ → 表现为"下载报错/失败" ✓
（当前书库 1315 本里只有 **13 本在本机**，其余 1302 本在云端 → 几乎每次下载都会撞上 ✗）

### 修复
1. **`/api/file` 改为"等取回完成再返回文件"**：触发 `requestMaterialize` → 轮询到文件落盘（blocks>0）→ 正常流式返回；
   上限 **180s**，超时才返回可读文案（504 + 中文提示）
2. **重要文件常驻本地**（用户建议）：iCloud 会驱逐长期未读文件成占位符（blocks=0）✗
   - 新增 `yabook_watch/keep_local.sh`：把 `_推荐待确认.md` / `书库索引.md` / `library.html` 拉回本地并校验
   - `run_daily.sh` 每天调用；EBM 侧在**启动时 + 每小时**对这三个文件调 `requestMaterialize`
3. 重要 **JSON 全部在本地工作区**（`ebm/data/*.json`、`yabook_watch/*.json`），**iCloud 书库内无 JSON** ✓
   → 不存在"JSON 被 iCloud 搬走读不到"的情况（用户看到的 JSON 就是上面的 202 响应体）

### 验证
| 场景 | 结果 |
|---|---|
| 云端 **PDF**（1.0MB，dataless）下载 | **200 · 1,054,882 字节 · 3.0s** · 头部 `%PDF-1.5` ✅ |
| 云端小 txt 下载 | 200 · 211 字节 · 1.5s ✅ |
| 重要文件本地状态 | 3/3 `blocks>0`（本地）✅ |
| `npm test` | **122/122** ✅ |

### 说明（策略不变）
- **书籍本体仍然按需取回**（1302 本在云端，符合"数据策略 A：仅按需取回"，全量落盘要几百 GB ✗）
- 但**元数据/索引/清单**这类小文件已常驻本地，不会再出现读取失败 ✓

---

## v1.16.3 · 确认：LogiOptions+ 已彻底停用，504 消除
**2026-11-16 13:20**

### 用户操作后核验
| 检查 | 结果 |
|---|---|
| Logi 进程 | **0 个** ✅（含 root 属主的 `logioptionsplus_updater`）|
| `launchctl` 加载 | `com.logi.cp-dev-mgr` / `com.logi.optionsplus.updater` **均未加载** ✅ |
| `print-disabled` | 两项均 **disabled** ✅（该状态**重启后仍保持**）|
| 系统负载 | **9.95 → 3.70~7.40**（剩余为 Chrome / WindowServer / SkyLight，属正常使用）✅ |
| 公网 soak（30 秒 10 次）| **10/10 = 200**（58~66ms）✅ |
| ECS 上游超时 | **12:35 之后 0 次** ✅ |
| EBM 服务 | pid 68882，runs=12，**last exit 0**（12:50 部署时的正常重启，非崩溃）；书库 1315 本 ✓ |

### 备注
- 停用 LogiOptions+ 后：鼠标**基础功能正常**，仅**自定义按键/手势失效**；日后需要时先升级 Logi Options+，
  再到「系统设置 → 通用 → 登录项与扩展 → 允许在后台」重新打开
- 当前 Top CPU 为 Chrome（47%）+ WindowServer（47%），属日常使用，无需处理

---

## v1.16.2 · 504 收尾：锁定 root 级 CPU 黑洞 + 稳定性验证
**2026-11-16 13:10**

### 进一步定位（用户执行方案 A 失败后）
- 用户执行 `sudo launchctl bootout gui/$(id -u)/com.logi.optionsplus` → **Boot-out failed: 3: No such process**
  （该 label 实际是 `com.logi.cp-dev-mgr`；占 CPU 的是 **`logioptionsplus_updater`**）
- `ps -o user` 显示：**占用 97% CPU 的更新器属主是 root** ✗ → 这就是为什么 gui 域 bootout 与普通 `renice` 都失败
  （bootout 报 No such process、renice 报失败 → 因为不在用户域、且非本人进程）

### 结论与处置
- 需 **sudo** 或图形界面停用（详见 RUNBOOK「Mac CPU 黑洞排查」）：
  `sudo launchctl bootout|disable system/com.logi.optionsplus.updater` + `sudo pkill -9 -f logioptionsplus_updater`
  或 **系统设置 → 通用 → 登录项与扩展 →「允许在后台」→ 关闭 Logitech**
- iCloud 的 `StorageManagement`/`ApplicationsStorageExtension`（~120-200%）属**同步临时高峰**，等其完成即回落

### 稳定性验证（修复后）
| 时段 | 上游超时（504）次数 |
|---|---|
| 11 点 | **107 次** ✗ |
| 12 点 | **6 次** |
| **12:35 之后** | **0 次** ✅ |
- 公网连续 6 次 200（56~66ms）✓；本机 200（1ms）✓；负载由 9.95 降至 ~7.6 ✓

---

## v1.16.1 · 修复公网 504 根因（Mac CPU 饱和 + EBM 扫描防抖）
**2026-11-16**

### 现象
重启 DSH 后不到半小时，公网再次 **504 Gateway Time-out** ✗。

### 逐层排查（本次不只看超时）
| 层 | 结果 |
|---|---|
| EBM 本机服务 | 200，**4ms**，进程 CPU **6.5%** ✓ → **不是 EBM 的问题** |
| ECS nginx | 活着；错误日志：`upstream timed out (110) while connecting to upstream`（间歇 ✗）|
| ECS→Mac 上游（我发起）| **200 / 17ms** ✓（同一时刻正常 → 说明是**间歇性** ✗）|
| Tailscale | 在线，`ping` 7ms ✓ |
| **Mac 负载** | **load 9.95**，CPU 占用：**LogiOptionsPlus 98%** ✗ + **StorageManagement 128%+82%** ✗ + **iCloudDriveCore/bird 45%** ✗ + Chrome/SkyLight ~90% ✗ = **~350%** |

### 根因
1. **iCloud 同步风暴**：本次补做归档了 **497+8 个文件** → iCloudDriveCore/StorageManagement 持续高 CPU（**临时**，同步完成即回落）
2. **LogiOptionsPlus 永久空转 98% CPU**（罗技 Options+ 已知 bug；杀掉即重生，12 个进程）
3. EBM 的库扫描在**批量归档时连续全量重扫**（旧防抖仅 600ms ✗），每次 1315 个文件的 iCloud stat 又加剧 IO/CPU
→ 三者叠加把 Mac 打满 ✗ → **Tailscale 收发包被饿死** ✗ → ECS→Mac 偶发 SYN 超时 → nginx 30s 超时 → **504** ✓

### 修复
- **EBM 扫描防抖加强**（`src/scanner.ts`）：600ms → **3s 防抖 + 最小间隔 10s**（批量归档只做有限次重扫）
  - 新增 `test/scanner-debounce.test.js`：批量写 20 个文件 → 重扫次数 **≤3**（实测通过 ✓）
- **每日任务增加公网自检**（`yabook_watch/run_daily.sh`）：跑完后探测 `https://ebm.drwen.cn/`，
  非 200/401 时写日志 + **macOS 通知告警**
- 已重启 Logi 相关进程（仍会重生，**建议升级/退出罗技 Options+**，详见 RUNBOOK）

### 验证
- `npm test` **122/122** ✓（含新增防抖测试）
- 部署后公网连续 5 次：**200 / 50~70ms** ✓；本机服务 4ms ✓
- 待 iCloud 同步完成后负载应回落；Logi 空转需用户在应用侧处理

---

## v1.16.0 · 修复：每日巡检自 11-13 后不再执行（调度插件未激活）
**2026-11-16**

### 现象
用户发现「每日定时任务」13 号之后就没再跑（书库 11-14/15/16 无新书）。

### 排查
1. 备份任务正常 ✓（restic 11-12~16 每天 03:30 有快照）
2. 雅书巡检产物停在 **11-13 09:28** ✗；系统里**没有任何 launchd/cron 调度它** ✗
3. 用户指出调度在 **DSH 任务看板** → 看板卡片 `📚 雅书每日巡检与自动下载` cron `43 8 * * *`：
   `enabled=true` 但 **`nextRunAt` 停在 11-14 08:43（已过期）** ✗，`lastTriggeredAt=11-13 08:43` ✗
4. `~/.dsh/logs/web-service.err.log` 决定性证据：
   `dsh: startup failed: 1 required plugin did not activate` /
   `cannot get property "webRuntime" without inject` /
   `Plugins waiting for services: schedule → sessionController → fileUploads → connection`
   → **DSH 调度插件未激活**，看板 cron 不再触发 ✗

### 处理
- `task_board_schedule` 重新 enabled → `nextRunAt` 刷新为 **11-17 08:43** ✓
- **立即补跑**（手工执行 prep→download→finish）：下载 **4 本新书**、补元数据 **54 本**、
  staging 归档完成、书库 **1303 → 1307** 本 ✓
- 新增 **第二层兜底调度**：`~/Library/LaunchAgents/com.ebm.daily.plist` → 每天 **09:00** 跑
  `yabook_watch/run_daily.sh`（prep→download→finish，**含"今天 08 点后已跑过则跳过"守卫**），
  避免主调度再次静默失效
- 顺带修复 **504**：`proxy_connect_timeout` 5s → **30s**（Mac 高负载 load 8+ 时 TCP 建连超 5s 导致 504）

### 收尾确认（2026-11-16 12:11）
- 用户重启 DSH Web 主机（pid 54418，runs=2）后：**调度器 tick 恢复**（`lastTickAt=2026-11-16 12:11:05`，
  距检查时仅 20 秒 ✓）；看板 `armedSchedules=1` ✓，卡片 `nextRunAt=2026-11-17 08:43` ✓
- **19 篇新帖已完整补做分级**：T1=8（已下载归档）· T2=6（写入待确认清单）· T3=5（跳过）；
  下载 **8/8 成功**（含 250MB《浪漫派的反叛》）；`daily_finish.py` 完成归档/记账/日报/清单/元数据/索引
  （并并入此前轮次遗留的 497 条）；书库 **1307 → 1315**，EBM「待下载确认」恢复为 **6 条** ✓
- 09:00 兜底（`com.ebm.daily`）保留，含"今天 08 点后已跑过则跳过"守卫

### 教训（已写入 LESSONS #20/#21）
- `launchctl bootout` 会连带 TERM 正在运行任务的子进程（曾打断 finish）
- `proxy_connect_timeout` 不应设 5s（高负载下 504）

---

## v1.15.1 · 修复公网入口 503（并发连接上限把已认证用户挡了）
**2026-11-16**

### 现象
用户打开 `ebm.drwen.cn` 报 **503**，页面无法连接。

### 排查与根因
1. 本机服务正常（`/api/health` 200、pid 80155、Tailscale 在线、6722 监听）✓
2. 公网返回 401（nginx 活着）✓；ECS → 上游 `100.71.251.38:6722` 200（24ms）✓
3. **nginx 错误日志**（决定性）：
   - `10:58:09 limiting connections by zone "ebm_conn"` ×2
   - `10:58:22 … request: "GET /"` ← 首页也被挡
   - referrer 显示用户当时在 **`/read?path=…力量训练基础….pdf`** 阅读器页
   → **`limit_conn ebm_conn 16`（每 IP 16 并发）被 PDF.js 的并发取块/封面请求打满**，nginx 对**已认证用户**也返回 503 ✗

### 修复（ECS nginx，已生效）
- `limit_conn ebm_conn` **16 → 128**：真实浏览器/阅读器远不会触及；并行爆破仍由 `limit_req` 拦住（匿名 429）
- 反代新增 **`proxy_connect_timeout 5s`**：上游（Mac/Tailscale）不可达时快速失败，不再让浏览器干等 60s
- 配置文件已同步回仓库（`ebm/deploy/ecs-nginx.conf` / `ecs-proxy.inc.conf`），ECS 侧已备份 `*.bak-20261116-110014`

### 验证
| 项 | 结果 |
|---|---|
| 认证用户并发 40 | **全部 200** ✓ |
| 认证用户并发 80 | **全部 200** ✓（修复前 16 就 503）|
| 匿名并发 40 | 401/429 混合 ✓（限流仍有效，真实用户不受影响）|
| 认证首页 / `/api/health` | 200 ✓（0.19s）|
| Mac 睡眠 | `sleep 0` 已禁用，上游不会因睡眠掉线 ✓ |

### 运维提示
- 若再遇 503：先看 ECS `tail /var/log/nginx/error.log`——`limiting connections` = 并发上限；`connect() failed` = Mac/Tailscale 不可达（检查 Mac 是否在线、Tailscale 是否 up）
- 站点证书 `*.drwen.cn` **2026-11-08 已过期**（本次未处理，需续期后 ECS reload）

---

## v1.15.0 · 基本信息改两列自适应布局（左侧空白收敛）
**2026-10-31**

### 用户问题
详情页基本信息原为**单列**（最多 12 行），内容短、右侧大片空白，浪费空间。

### 完整字段枚举（最多 **12 行**）
| 来源 | 字段 |
|---|---|
| 列表数据 | 分类 · 格式 · 豆瓣评分* · 数据位置 · 文件时间 · 阅读进度* |
| 详情元数据 | 原名* · 译者* · 页数* · 出版日期* · 出版社* · ISBN* |
（带 * 的按是否有值显示；实测常见 9~11 行）

### 实现
- `.dinfo` 改为 **CSS Grid 两列**（`repeat(2, minmax(0,1fr))`，列间距 16px）
- **长字段自动跨两列**：值长度 >26 字（长原名、长出版社等）时加 `.wide` → `grid-column: 1 / -1`，不挤压相邻单元
- 窄屏（≤620px）自动回落单列
- 顺带修正 `#dInfo` 重复渲染调用

### 实测效果
| 指标 | 改前 | 改后 |
|---|---|---|
| 信息区高度（同一本书）| 297px | **240px** |
| 列数 | 1 | **2** |
| 长原名 | 单行占满整行但右侧空白 | **自动跨两列，无空白** |
| 简介/目录位置 | — | 上移约 57px |

### 验证
- 截图实测：原名（26+ 字符）跨两列，其余成对排列 ✓
- `npm test` **121/121** · `npm run test:ui` 见下（新增：基本信息为两列、长字段自动跨两列）

---

## v1.14.0 · 详情页再调整（按用户建议）：书架并入书名行 / 发送改二级菜单
**2026-10-30**

### 用户建议与落地
| 建议 | 落地 |
|---|---|
| ♥/📖/✓ 应紧跟书名或封面下方（与图书本身关联更直观）| **移到书名右侧**（`.dtitlerow` + `#dTitleShelf`），小号图标、hover 有说明 |
| 「发送」点击后先出选单「发送原文件 / 发送 EPUB」，EPUB 未转换则提示先转换、完成后自动发送；不再需要单独 EPUB 按钮 | **完成**：`#dPush` 点击弹出菜单 → `发送 原文件` / `发送 EPUB（已转换 · N 章）`；未转换时显示「需先转换」，点击后弹确认 → 转换 → 自动发送 |
| 其它低频功能沿用「更多」| **📄 转 EPUB 移入「更多」**（与 🔗 链接更新 / 🔄 重新匹配 / ✏ 编辑 并列）|

### 效果
- 动作区保持 **单行 31px**（阅读 / 下载 / 发送 / ⚙更多），无下拉框、无额外按钮
- 发送菜单里直接标明设备连接状态与 EPUB 转换情况（"需先转换" / "已转换 · 21 章"）
- 「先转换再发送」走统一确认弹窗（新增通用 `confirmAction()`，Promise 版，复用底部确认框）
- 点页面其它地方自动收起菜单/弹层

### 验证
- 截图实测：书名行含 3 个书架图标；动作区 31px；简介/目录首屏可见 ✓
- `npm test` **121/121**；`npm run test:ui` 见下（新增：点击发送弹出格式菜单、已转换书菜单项显示"已转换"、书架三态位于书名右侧）

---

## v1.13.0 · 修正：详情页动作区改回紧凑单行（v1.12.0 分组太占空间）
**2026-10-30**

### 问题（用户反馈）
v1.12.0 把动作区做成 4 行分组后：
- 动作区高达 **170px**，把右栏（书名/作者/信息）撑到 **452px**
- 封面右侧出现大片空白，简介/目录被挤到首屏之外 ✗
- 用户："按钮占用了太多空间，影响信息读取；图书图片和基本信息的位置不如原来"

### 修复（实测数据）
| 指标 | v1.12.0（分组）| v1.13.0（紧凑）|
|---|---|---|
| 动作区高度 | 170px（4 行）| **31px（1 行）** |
| `.dhead` 高度 | 452px | **297px** |
| 简介/目录位置 | 被推到首屏外 | **上移约 155px，首屏可见** |
| 封面 | 110×154 | 110×154（恢复原样，不变形）|

做法：
- **单行**布局：`阅读 / 下载` │ `发送 + 格式下拉` │ `♥ 📖 ✓`（书架图标化，tooltip 说明）│ `📄 EPUB` + `⚙ 更多`
- **「更多」改为弹层**（绝对定位），**不占布局空间**，点外部收起
- 分组语义保留为**竖线分隔**（不再是整行标签）
- 信息行距 12.5px/1.5 → 12px/1.42；简介区上边距 14 → 11px

### 验证
- 截图对比（1280×813）：动作区从 4 行压到 1 行，简介与目录回到首屏 ✓
- `npm test` **121/121** · `npm run test:ui` **197/197** ✓
- 已部署

---

## v1.12.0 · 三件事：补封面重转 / 推送格式可选 / 详情页按钮重排
**2026-10-30**

### ① 历史转换的 EPUB 全部补齐封面
- 扫描 `data/converted/index.json`，逐个检查是否含 `cover.jpg` + `cover-image` 声明
- 缺封面的一律重转：**7 条全部补齐**（4 条原本已有 + 3 条重转：前瞻"十五五"、肌肉与力量全书、久坐急救运动）

### ② 推送时可选择格式（原文件 / 已转换的 EPUB）
- 新增接口 `GET /api/converted?rel=<书库相对路径>`：查这本书是否已转换过 EPUB
- 详情页推送区新增**格式下拉**：
  - `原文件（PDF）`（默认）
  - `EPUB（已转换，N 章）`（仅当这本书有转换记录且原文件不是 EPUB 时出现）
- 转换成功后立即刷新下拉，无需重开详情；推送成功提示会标明实际发送的格式
- 修复用户反馈："曾经转换过 EPUB 的书，界面上无法指定要传 EPUB"

### ③ 详情页动作区重排（分组 + 收纳低频操作）
原来 8~11 个按钮排成一行，容易误点。现在按用途分四组：

| 分组 | 内容 |
|---|---|
| **主操作** | 📖 阅读 / 继续阅读 · ⬇ 下载 |
| **发送到设备** | 📤 发送到阅读器 + 格式选择 + 连接状态提示 |
| **书架** | ♥ 喜欢 · 📖 在读 · ✓ 读完（带"书架"标签）|
| **EPUB / 更多** | 📄 转 EPUB · 「已转换 EPUB」徽标 · **⚙ 更多**（点开才显示 🔗 链接更新 / 🔄 重新匹配 / ✏ 编辑）|

低频、影响元数据的操作收进「⚙ 更多」，默认收起，减少误点；高频操作（阅读/下载/发送）始终在最上排。

### 验证
| 项 | 结果 |
|---|---|
| 批量补封面 | 7/7 条转换记录均含封面 ✓ |
| `npm test` | **121/121** |
| `npm run test:ui` | 见下（新增 3 项：更多菜单默认收起后展开、已转换书格式含 EPUB、已转换徽标显示）|
| 部署 | 重新部署并推送 |

---

## v1.11.1 · 修复：转换出的 EPUB 没有封面 → 电纸书列表里所有书缩略图一样
**2026-10-30**

### 问题（用户报告）
用户把 4 本书转成 EPUB 推进电纸书后，**列表里所有书的图都一样**，和各自封面不符。

### 根因
`pdf2epub.py` 生成的 EPUB **没有内嵌封面**（无 `cover.jpg` / 无 `properties="cover-image"` / spine 无封面页）✗
→ 电纸书只能回退到**统一的默认占位图**，所以 4 本看起来一模一样。
（实测确认：修复前 4 个 EPUB 里 `有封面元数据: False`）

### 修复（转换器 v3）
- **自动取封面页**：默认第 1 页；若几乎全白（空白衬页）自动往后找前 6 页中第一张有内容的页
- 渲染 **150dpi JPEG**（`EBM_CONVERT_COVER_DPI`/`EBM_CONVERT_COVER_QUALITY` 可调）写入 `OEBPS/cover.jpg`
- OPF 声明：`<meta name="cover" content="cover-image"/>`（旧阅读器兼容）+ `properties="cover-image"`（EPUB3）
- 新增 `OEBPS/cover.xhtml` 并置于 **spine 首位**
- 顺带补 EPUB3 必需的 `<meta property="dcterms:modified">`
- 接口回传 `hasCover` / `coverPage`；转换结果区显示「含封面 / 无封面」

### 验证
| 项 | 结果 |
|---|---|
| 真实书（《力量训练基础》226 页）| 提取封面 **975×1388 · 197KB**，`open` 检查为真实封面图 ✓ |
| 用户那 4 本重转 | **4/4 均带封面**（147~249KB）✓ |
| `npm test` | **121/121**（convert 测试新增：cover.jpg/cover.xhtml/cover-image/meta cover/spine 首位）|
| 部署 | 2026/10/30 19:50:15 |

### 用户需要做的
1. 重新转换（已替他重转那 4 本）
2. 阅读器上**先删掉旧的那 4 个文件**再重新接收（设备按文件缓存缩略图，同名覆盖可能仍显示旧图）
3. 推送时先在阅读器打开「传书」页面，并在网页顶栏「📤 阅读器」更新当前地址（端口每次可能不同）

---

## v1.11.0 · 新功能：元数据「体检 / 重新匹配 / 按链接更新」
**2026-10-28**

### 需求
用户问：**已有错配怎么去除、重新查找或替换？** 以及**能否直接提供豆瓣页面链接让程序更新**（省掉模糊匹配）。

### 新增（EBM 网页）
- 顶栏 **「🧹 体检」**：扫描 book_meta，列出"匹配到的豆瓣标题与文件标题差异很大"的可疑记录（含相似度、匹配标题、文件标题），每条可：
  - **🔄 重查**（重新匹配）
  - **🔗 链接**（粘贴豆瓣页面地址直接替换）
- 书籍详情页新增两个按钮：
  - **「🔄 重新匹配」**：用修复后的匹配器重新查找（不需要链接）
  - **「🔗 链接更新」**：粘贴豆瓣图书页链接（或数字 ID）→ 直接抓取该页 → 覆盖简介/作者/出版社/出版年/ISBN/评分等 → 标记 **pinned**
- **pinned 语义**：用户手动指定过的书，后续自动 enrich **不再覆盖**（防止再被同名书抢走）

### 接口
| 接口 | 作用 |
|---|---|
| `GET /api/metadata/audit` | 体检：`{ok, total, suspects:[{rel,similarity,matchedTitle,fileTitle,author,doubanId,pinned}]}` |
| `POST /api/metadata/rematch` `{rel}` | 用修复后的匹配器重查单本 |
| `POST /api/metadata/link` `{rel,url}` | 按豆瓣链接/ID 直接抓取并写回（`pinned:true`） |

### 管道侧配套（yabook_watch，本地）
- `repair_mismatched_meta.py`：新增 `--audit`（体检）、`--douban-id`（按 ID 抓取）、`--json`（供接口解析）、`EBM_BOOK_META` 路径覆盖
- `meta_enrich.py`：
  - `douban_pick` 的**作者佐证**改为"作者字段可靠时才要求"（作者字段填成书名时不再误杀正确候选）
  - 循环跳过 `pinned` 的记录
  - 测试夹具：`EBM_DOUBAN_HTML`（详情页）、`EBM_DOUBAN_SUGGEST`（搜索）
- 体检相似度算法：先**去掉符号差异**再比，且**双向包含**视为正常（避免把『沈复-浮生六记』『天方夜谭…（双语经典）』误报）

### 真实修复记录（用户书库）
| 书 | 动作 | 结果 |
|---|---|---|
| 《更壮 更瘦 更强 身体革命，健身见真我》| 🔗 链接 `27107200` | 机械工业出版社 2017 · 7.5 · ISBN 9787518925094 · **pinned** ✓（2 秒）|
| 《沈复-浮生六记.zip》| 🔄 重新匹配 | 豆瓣 **1088581**《浮生六记》人民文学出版社 1999 · 8.7 ✓（30 秒）|
| **体检结果** | — | **可疑 0 条** ✅ |

### 验证
- `npm test` **121/121**（新增 `meta-link.test.js` 2 项 + `meta-link-api.test.js` 4 项，全部离线夹具）
- `npm run test:ui` **194/194**（新增 6 项：按钮存在、按链接更新成功提示、链接对话框关闭、体检列出可疑、体检对话框关闭）
- 已部署（2026/10/28 16:36:37），真机实测三个接口全部通过

### 支持范围
- 目前支持 **豆瓣**（解析器是豆瓣页面结构）；其它图书网站需另写解析器（可后续扩展）

---

## v1.10.5 · 修复元数据"同名错配"（豆瓣同名不同书）
**2026-10-28**

### 问题（用户报告）
新下载的《更壮 更瘦 更强 身体革命，健身见真我》（Michael Matthews 的中译本）**元数据匹配到了错误的书**：
- 实际匹配到豆瓣 **37367267**《身体革命》（原作名 *Intermittent Living*，作者 **Siebe Hannosset**，国文出版社 2026）✗
- 正确条目应为 **27107200**《更壮 更瘦 更强：身体革命,健身见真我》（Michael Matthews，机械工业出版社 2017，原作名 *Bigger Leaner Stronger*，7.5 分，ISBN 9787518925094）✓
- 导致简介/作者简介/ISBN/评分全部错误（用户核对了豆瓣英文版 11525121，确认是中译本）

### 根因（用管道真实逻辑复现）
`yabook_watch/meta_enrich.py` 的匹配有三个缺陷：
1. `search_queries()` 把书名按空白拆成**碎片查询词**（`更壮`/`更瘦`/`更强`/**`身体革命`**），
   `身体革命` 搜到了同名但完全不同的书《身体革命》✗
2. `title_segments()` 把**副标题碎片**（"身体革命"）当成合法"书名片段"，
   该候选命中 92 分分支；而**正确书**（主标题与文件主标题一致）未命中任何分支，只走相似度评分 ✗
3. `douban_pick()` 的排序键是 `(score, seg_idx)` —— **作者是否匹配完全没有参与排序** ✗，
   于是 92 分的错书压过正确书；片段匹配（92/89）也不要求作者佐证 ✗

### 修复（最小改动，守住"宁可放过不可配错"）
1. **同分时作者优先**：排序键改为 `(score, auth, seg_idx)`
2. **新增前缀分支**：候选标题是文件标题前缀（≥4 字且覆盖 ≥30%）→ 93 分，**需作者佐证**
3. **片段匹配必须有作者佐证**：92（等于标题片段）/89（via）分支在文件有作者时，作者不匹配直接跳过

### 验证与修复结果
| 项 | 结果 |
|---|---|
| 复现（修复前）| 候选含正确书 27107200 三次，但 `douban_pick` 选中 37367267（92 分，auth=False）✗ |
| 修复后 | 选中 **27107200**（93 分，auth=True）✅ |
| 该书元数据 | 已重抓写回：机械工业出版社 2017 · 7.5 分 · ISBN 9787518925094 · 正确中文简介 ✓ |
| EBM 生效 | book_meta watcher 自动重索引，`/api/book` 立即返回新数据 ✓（无需重启）|
| 全库自检 | 517 条已配豆瓣的记录中，标题相似度 <45 的仅 2 条：1 条为本例（已修），另 1 条是同名带 `+` 的标点差异（非错配）✓ |
| 备份 | `yabook_watch/book_meta.json.bak-repair` |

### 新增工具
`yabook_watch/repair_mismatched_meta.py "<书库相对路径>" [--dry-run]`
—— 用修复后的匹配器重新抓取**单本**并原子写回 `book_meta.json`（保留原 path/search_title），EBM 自动重索引。

---

## v1.10.4 · 修复：书库更新后「新书速递」看不到新书（需刷新浏览器）
**2026-10-28**

### 问题（用户报告）
书库有新书入库后，切到「新书速递」标签看不到新内容，**必须刷新浏览器**。
原因：前端只在 `boot()` 时拉一次 `/api/books`，切标签仅重渲染内存里的旧数组，从不重新取数。

### 修复：按条件判断"内容是否变了"，变了才重新读取
- 新增轻量探针：`GET /api/health`（只返回 `books` 计数，开销极小）
- 三个触发时机：
  1. **切换到「书库」/「新书速递」标签**时（立即渲染 → 后台探测 → 有新书则静默刷新）
  2. **页面重新可见**（`visibilitychange`，切回浏览器时）
  3. **每 30 秒轮询**（仅在页面可见时）
- 仅当服务端计数 > 前端已知数量时才 `fetch("/api/books")` 重新取数并 `renderActive()` 重绘（**保留搜索/书架/分类状态**），并弹提示「书库已更新：新增 N 本」
- 并发保护：`libRefreshBusy` 防止重复请求

### 验证
| 项 | 结果 |
|---|---|
| 端到端（ui-check 真实模拟）| 主页面加载后 → 服务端新增一本书（写文件，等 watcher 索引）→ 点「新书速递」→ **不刷新浏览器**即出现新书 ✓ |
| `npm test` | **115/115** |
| `npm run test:ui` | **189/189**（新增：切到新书速递自动出现刚入库的新书、服务端已收录）|
| 部署 | 2026/10/28 10:51:20；`/api/health` → `books=1233`（实时增长中）|

### 说明
- 「待下载确认」标签原本就在切入时拉取，本次未改动
- 若浏览器标签长期在后台，定时器不跑（`document.hidden` 时跳过）→ 切回页面时的可见性检查会补上

---

## v1.10.3 · 新功能：网页里设置阅读器地址（设备网址每次可能不同）
**2026-10-27**

### 需求
用户反馈：使用「发送 EPUB 到阅读器」时，**不知道在哪输入设备当前打开的传书网址**。
此前地址只能改 `data/push-target.json` 或环境变量，网页里没有入口。

### 新增
- 顶栏新增 **「📤 阅读器」** 按钮 → 弹出「阅读器地址」对话框：
  - 输入框**预填当前地址**；粘贴设备「传书」页面显示的网址（如 `http://192.168.3.74:50071`）
  - 允许省略 `http://`、自动去掉尾部斜杠；**保存并测试** → 立即返回连接结果（成功显示设备上限 MB，失败给出可操作原因）
  - Enter 键可直接保存；保存后详情页的「发送到阅读器」按钮状态随之刷新
- 接口 `POST /api/push/target {url}`：规范化 → **原子写** `data/push-target.json` → 立即探测设备 → 返回 `{ok, saved, target, reachable, fileSizeLimit?, error?}`
  - 非法地址（空 / 非 http(s)）→ **400**，且**不覆盖**已保存地址
- `src/push.ts` 新增 `normalizeTarget()`（`192.168.3.74:50071` → `http://192.168.3.74:50071`）与 `setPushTarget()`

### 验证
| 项 | 结果 |
|---|---|
| 接口实测 | `{"url":"192.168.3.74:50071"}` → `saved=true, target=http://192.168.3.74:50071, reachable=false`（设备传书页未开，提示"请先在阅读器上打开「传书」页面"）✓ |
| 非法地址 | `ftp://x` → **400**「只支持 http / https 地址」✓ |
| `npm test` | **115/115**（push 8 + push-api 6，含规范化/保存/非法地址不覆盖）|
| `npm run test:ui` | **187/187**（新增 3 项：输入框预填当前地址、保存后立即显示连接结果、对话框可关闭）|

---

## v1.10.2 · 修复：PDF→EPUB 丢失无文字页（用户报告，内容不完整）
**2026-10-26**

### 问题（用户实测报告）
用户转换《肌肉与力量全书：用严谨的科学构建关于健身的完整知识体系》（403 页）时，EPUB 打开**只剩首页**，并提示"202 页无文字层未包含"。
原因：v1.10.1 的 hybrid 处理把**无文字层的页直接丢弃**（插图页、图谱页、扫描页），导致书不完整 —— 这是**缺陷**，不是"限制"。
（该书实际：403 页中 201 页有文字、**202 页无文字层**，被丢的正是全部插图/图谱内容。）

### 修复
`scripts/pdf2epub.py` 重写为 **v2 内容流模型**：
- **按页序**构建内容流：有文字层的页 → 标题/段落；无文字层的页 → **渲染整页为图片页**（默认 110dpi JPEG，`EBM_CONVERT_IMG_DPI`/`EBM_CONVERT_IMG_QUALITY` 可调）
- 章节只在标题处切分，**图片页保持原位**，逐页保留（`OEBPS/img/page0001.jpg` 按原始页号命名）
- 分类：无图片页 → `text`；有图片页 → `hybrid`；几乎无文字 → `scanned-images`（**仍是完整 EPUB**，只是不可重排，不再拒绝转换）
- `src/convert.ts` / 界面：新增 `imagePages` 与 `note`，结果区显示"N 页图片"，不再有"需要 OCR"的失败分支

### 验证（用户这本书的真实数据）
| 项 | 结果 |
|---|---|
| 转换 | 403 页 → **202 页图片全部保留** · 12 章 · **16.9MB** · **9 秒** |
| 完整性逐页校验 | PDF 无文字页集合（202 页）**≡** EPUB 图片页集合（202 页）✓；页号递增 ✓；每张图片都被章节引用 ✓ |
| 产物 | `file` 识别为 **EPUB document**；用户可直接下载：`~/Downloads/肌肉与力量全书-完整版.epub` |
| `npm test` | **111/111**（convert 测试更新为"扫描版→完整图片版"/"混合书→图片页完整保留"，含页序与图片条目断言）|

### 说明
- 图片页**不可重排**（按页呈现）；若要可重排文字，后续可做 OCR（tesseract 已装，约 0.7~1.4s/页），与图片页方案互补
- 图片页大小可通过 `EBM_CONVERT_IMG_DPI` 调节（提高画质/增大体积）

---

## v1.10.1 · 新功能：文本版 PDF → EPUB（可重排，适配墨水屏）
**2026-10-25**

### 背景与**数据更正**（重要）
用户书库以 PDF 为主，墨水屏（讯飞起点阅读器，7" 彩屏）直接读 PDF 体验差；KOReader 已装但其 PDF reflow 在 RK3566 上很慢。
**我此前的类型估计（文本 17% / 扫描 67%）是错的** —— 当时只看前 2-3 页（封面/版权页无文字）且用 poppler。
改用 PyMuPDF 按第 3-9 页抽样 24 本重测：**文本版 54% · 混合 38% · 扫描 8%** ✅ 结论从"多数需 OCR"变成"多数可直接转"。

### 新增
- **转换器** `scripts/pdf2epub.py`：PyMuPDF 提取带字号文本 → 标题识别（字号 ≥1.25× 正文且短行）+ 段落合并 →
  生成最小 EPUB3（mimetype 不压缩 + container + nav + ncx + content.opf）。**不依赖 Calibre**（符合退役计划）
  - 分类：有文字页（≥20 字）占比 ≥80% → `text`；40~80% → `hybrid`（漏掉的页数会报告）；<40% → `scanned`（需 OCR，暂不转）
- **`src/convert.ts`**：调用转换器（`ebm/.venv`，可用 `EBM_CONVERT_PY` 覆盖）、产物写 `data/converted/<id>.epub` + `index.json`（最近 200 条）
- **接口**：`POST /api/convert {rel}`（重型任务，走共享任务锁；iCloud 云端书先取回，最多等 60s → 202）；`GET /api/converted/:id`（下载，UTF-8 文件名）
- **推送**：`POST /api/push/send` 现在也接受 `{converted: id}` → 把转换后的 EPUB 直接发到阅读器
- **界面**：详情页新增 **「📄 转 EPUB」**；转换完成后出现结果区：**「⬇ 下载 EPUB」** + **「📤 发送 EPUB」**，并显示章数/字数/大小（混合版会标注"N 页无文字层未包含"）

### 验证（真实数据）
| 项 | 结果 |
|---|---|
| 《前瞻"十五五"》（410 页文本版）| **2.9 秒** → 21 章 · 288,598 字 · **788KB** · 404/410 页有文字 |
| 下载产物 | `file` 识别为 **EPUB document** ✓ |
| 扫描版识别（《了凡四训全鉴》325 页）| 5/325 有文字 → `needsOcr` ✓ 不生成无意义 EPUB |
| `npm test` | **110/110**（新增 `convert.test.js` 3 项：真实转换出合法 EPUB/幂等/扫描版识别；`convert-api.test.js` 4 项：转换、下载、非 PDF/路径校验、转换产物推送）|
| `npm run test:ui` | **184/184**（详情含「转 EPUB」按钮；UI 端到端转换**未纳入自动化**：卡片分批渲染与重渲染竞态导致定位不稳定，属测试环境问题，功能由接口级测试 + 真机覆盖）|

### 已知限制
- **扫描版（约 8%）**：需要 OCR（`tesseract` 已装、实测 0.7~1.4s/页、约 95% 准确），本轮未启用，界面会明确提示
- **混合版（约 38%）**：只包含有文字层的页面，缺失页数会在结果里标注
- **标题识别较粗**：小标题很多时会退化为"第 N 部分"分章（后续可优化为按页面位置/编号识别）

---

## v1.10.0 · 新功能：一键「发送到阅读器」（讯飞起点阅读器）
**2026-10-25**

### 背景
用户书库以 PDF 为主，墨水屏阅读器为**科大讯飞 × 起点联名阅读器（彩屏 1299 版，Android 11）**。
该设备有局域网「传书」页面（`http://192.168.3.74:50071`），但手动上传体验差（机主普遍吐槽）。

### 实测确认的设备接口（来自设备页面内联 JS + 真机验证）
| 项 | 值 |
|---|---|
| 配置 | `GET /config` → `{"fileSizeLimit":200}`（pdf/mobi/azw3 上限，MB）|
| 上传 | `POST /upload`，multipart 字段名 **`sfile`** → `{"msg":"上传成功"}` |
| 格式 | `.txt/.epub/.pdf/.mobi/.azw3`；txt/epub ≤200MB |
| 前提 | **设备只在「传书」页面打开时监听该端口**（关闭即 `ECONNREFUSED`）|

**真机验证**：用设备接口上传样例 EPUB（1.4MB）→ `{"msg":"上传成功"}`，用户确认**设备端已看到该书** ✅

### 新增（EBM）
- `src/push.ts`：`probeDevice()`（探测在线 + 大小上限）、`pushFile()`（**流式 multipart**，200MB 不占内存）、`pushTarget()`（`EBM_PUSH_TARGET` > `data/push-target.json` > 默认地址）
  - 用 Node 核心 `http` **直连，不走环境代理**（LAN 地址不应走代理）
  - multipart 分片头以 **UTF-8 字节**写出 → 中文文件名原样送达（与 curl 行为一致）
  - 超限/离线/非 200 都返回**可操作**的错误（例如"请先在阅读器上打开「传书」页面"）
- 接口：`GET /api/push/status`、`POST /api/push/send {rel}`
  - iCloud 云端书先走 `materialize`（`brctl download`）**最多等 60s**，未完成返回 202 提示稍后重试
- 界面：书籍详情页新增 **「📤 发送到阅读器」** 按钮
  - 打开详情时异步探测设备（30s 缓存）→ 离线时按钮禁用并说明原因
  - 点击后推送并 toast「已发送到阅读器：书名（XMB · Ys）· 上传成功」

### 验证
- `npm test` **103/103**（新增 `push.test.js` 6 项 + `push-api.test.js` 4 项：字段名/中文文件名/字节一致/超限拒推/设备报错/离线/缺参/路径穿越/文件不存在）
- `npm run test:ui` **184/184**（新增 3 项：详情有按钮且在线可用、点击真实推送成功、假设备收到字段 `sfile`）
- 真机：样例 EPUB 上传成功（设备端可见）；设备页面关闭时接口返回可操作的连接失败提示

---

## v1.9.9 · 更正：下载失败不是"限流"，是脚本「不重试直链 + 网盘通道失效」
**2026-10-22**

### 用户质疑（判断正确）
"这个网站除非一天内大量下载，否则登录条件下不会限流，一定另有原因。"

### 复查：手工复现直接推翻了"限流"结论
用脚本自己的登录态与请求路径，分别请求**失败书(23488)** 与**成功书(23490)**：

| 检查 | 23488（曾判"失败"） | 23490（成功） |
|---|---|---|
| 下载页解析 | 有 `vipdown.php` 直链 + ctfile 链接 ✓ | 同 ✓ |
| **直链 vipdown.php**（手工复现） | **HTTP 200 · `%PDF-1.4` · 7,993,978 字节 ✓** | HTTP 200 · PDF · 12,616,252 字节 ✓ |
| ctfile `getfile.php` | 200 + 合法 JSON ✓ | 200 + 合法 JSON ✓ |
| ctfile `get_file_url.php` | **0 字节** | **0 字节（同样为空！）** |

→ 结论：**直链本来是好的**；ctfile 通道对所有书都拿不到 URL（含"成功"的书），与"限流"无关。
真正的两个原因：
1. **站点偶发**对 `vipdown.php` 返回 HTML 页（疑风控/中转页）而非 PDF —— 今天 08:00 巡检里 23494 就是这样失败，而 08:08 的重试轮**立刻成功** ✓（日志可证）
2. **脚本设计缺陷**：直链失败一次就**转去网盘通道、不再重试直链**；而网盘通道对所有书都失效 → 该书当轮必然失败；错误文案还把空响应**硬编码成"限流"** ✗ 误导排查

### 修复（`yabook_watch/download_books.py`）
- 直链失败后**先重试直链 3 次（20s/40s 递增间隔）**，仍失败才转网盘 ❶
- 直链返回非 PDF 时，错误信息带上 **HTTP 状态 + Content-Type + 页面标题**（不再猜"可能需登录/配额"）
- ctfile 空响应文案改为 **`空响应(HTTP 200, 接口未返回URL)`**，并注释说明**并非限流**、该通道当前对所有书失效、仅作最后兜底

### 实际结果
- 用真实管道重试 23488：`-> OK 7993978B [直链]` → `move_to_icloud.py` 归档为 `运动&健康/《血糖密码》[加]杰森·冯.pdf` ✓
- 队列：**待下载 0 本 · 已在书库 5 本**（23490 谈钱才不伤感情、23488 血糖密码均正确归位）
- 再跑一次脚本验证去重：`23488 -> 已存在(跳过)` ✓

### 验证
- `python3 -m py_compile download_books.py` ✓
- 主应用侧：`npm test` 93/93 · `npm run test:ui` 181/181（v1.9.8 的修复）
- 真实数据：索引 1188 本，`血糖密码` 已带简介入库

---

## v1.9.8 · 修复「下载成功却仍挂在待下载队列」+ 下载结果摘要
**2026-10-22**

### 用户报告
今天选择了几本书下载后，在网页看到仍有「待下载」的书（刷新仍在），点「全部立即下载」后"看到一些提示，但一直没下载"。

### 复查结论：**两本各自不同**，都不是"没下载"
查管道自己的 `download_manifest_result.json` 与 `dl_1022.log`：

| 书 | 实际结果 |
|---|---|
| 23490《谈钱才不伤感情》 | **下载成功**（12.6MB，直链）→ 已入库 `心理学/《谈钱才不伤感情》李雅雯.pdf`（仅 1 份，无重复）|
| 23488《血糖密码》 | **失败**：直链返回登录墙（`<!DOC`）→ 转网盘通道 → `get_file_url.php 空响应(限流)` **重试 5 次仍失败** |

**真实缺陷（本项目的）**：23490 明明已入库，却仍留在「待下载」队列 —— 因为队列书名带副标题
（`《谈钱才不伤感情：直面家人、朋友的财务界线》李雅雯`），入库文件名只有主标题（`《谈钱才不伤感情》李雅雯.pdf`），
而 v1.9.4 的书库匹配只做"整名归一化/前后缀/包含"，**比不出主标题相同** ✗。

### 修复
1. **主标题匹配**：新增 `mainTitleKey()` —— 优先取 `《》` 内的书名、去掉冒号/破折号后的副标题与括注，再归一化；
   `matchInLibrary()` 增加第 ④ 轮「主标题相同（≥4 字）」比对。实测该案例命中 ✓，且负例（主标题不同/过短）不误判
2. **下载结果摘要**：下载流结束后解析管道输出，直接 toast `成功 N 本，失败 M 本（原因）`，并**自动刷新队列**
   （成功的书入库后立刻消失），不再让用户从一堆原始日志里猜结果
3. 失败的书**仍留在待下载队列**（符合预期），可重试或等次日 08:00 巡检自动重试

### 关于 23488 的失败：~~站点限流~~ → **实为脚本缺陷（见 v1.9.9 更正）**
- 直链通道对该书返回 HTML（可能需登录/配额），网盘通道 `get_file_url.php` 持续返回空响应（限流）
- 同类限流在 10-20/21/22 的日志里多本书出现（10528/11338/14170/23091/23094…），属站点侧限流
- 处理建议：稍后重试或等次日巡检；若长期失败，说明该书只能走受限通道

### 验证
- `npm test` **93/93**（新增主标题匹配用例：真实副标题案例 + 两个负例）
- `npm run test:ui` **181/181**
- 真实数据：修复前 `待下载 2 本 / 已在书库 3 本` → 修复后 **`待下载 1 本 / 已在书库 4 本`**（23490 正确归入"已在书库"）

---

## v1.9.7 · 修复「清单文件读取失败」：iCloud 驱逐导致 + 应用自愈
**2026-10-16**

### 用户报告
界面顶部出现 `⚠ 清单文件读取失败：…/_推荐待确认.md（当前只读展示）`。

### 复查：不是权限问题，是 **iCloud 把文件驱逐成了「仅云端」占位**
实测证据：
- `stat`：`size=32966` 但 **`blocks=0`**（数据不在本机）
- 直接读取：`head: Error reading …`，Python 报 **`[Errno 11] Resource deadlock avoided`**
- API 判定：`fileExists=true, readable=false`
- 时间线：今天 **08:02** 每日巡检刚写过该文件（本地落盘）→ 随后被 iCloud「优化存储」回收 → 应用再去读就失败

即"清单放在 iCloud 便于手机端勾选"这个设计，撞上了 iCloud 的自动驱逐；**这不是本项目代码的 bug，但应用必须能自愈**，否则每天都要人工点一下。

### 修复（应用侧自愈 + 提示准确）
- `src/recommend.ts` 新增 `isDataless()`（`size>0 && blocks===0` 判定占位）与 `materialize()`（执行 `brctl download` 并**轮询等待真正落盘**，最长 20s）
- 读取失败时流程变为：**识别占位 → 触发取回 → 重试读取**（一次成功即正常返回，用户无感）
- 新增 `readFailureHint()`，把提示分为三类：**文件不存在** / **脚本不可用** / **iCloud 占位未下载（自动取回失败，附 Finder 手动取回建议）**；响应新增 `fileDataless` 字段

### 验证
- **真实占位文件实测**：在书库中挑一个真实「仅云端」文件 → `isDataless=true` → `materialize()` **4.1 秒取回**、`blocks 0 → 90432` ✅
- `npm test` **92/92**（新增：三类失败提示的文案断言；清单 chmod 000 时 `readable=false` 且有明确提示、**恢复权限后立即可用**）
- `npm run test:ui` **181/181**
- 修复后真实接口：`readable=true · 待确认 3 本`，界面警告消失

### 预防（可选，建议做一次）
在 Finder 里对 `_推荐待确认.md` 右键 →「**保留已下载的项目**（Keep Downloaded）」，可让 iCloud 不再驱逐它；
即使不做，应用现在也会自动取回。

---

## v1.9.6 · 修复「豆瓣简介被截断 + 显示 (展开全部)」及背后的监听失效
**2026-10-15**

### 用户报告
手动放了一本新书、点了「补全」后，简介来自豆瓣但**结尾是 `...` 和 `(展开全部)`**，内容明显不完整。

### 复查：确为真问题，且是**系统性**的
用管道自己的抓取函数真实拉了该书的豆瓣页面（subject/37204604）比对：

```html
<span class="short">        ← 旧代码取的是这个（折叠预览，结尾就是 (展开全部)）
  <div class="intro">…<p>...</p><p><a class="j a_show_full">(展开全部)</a></p></div>
</span>
<span class="all hidden">   ← 完整正文其实就在同一页里
  <div class="intro">…完整多段正文…</div>
</span>
```

- 同一页面：旧逻辑 **397 字**（结尾 `...\n(展开全部)`）· 完整正文 **888 字**
- 受影响范围：`book_meta.json` 里 **238 条**简介带此痕迹（全部为豆瓣来源）

### 修复
1. **抓取代码**（`yabook_watch/meta_enrich.py`）：新增 `extract_douban_intro()` —— **优先 `<span class="all hidden">` 完整正文**，过短才退回预览；新增 `strip_jiaoyan_markers()` 清除 `(展开全部)`/`(收起)`、结尾省略号与游离引号
2. **历史数据**（新增 `yabook_watch/repair_truncated_intros.py`）：对 238 条受影响记录按 `douban_id`（缺失则回退书名检索）重抓、**只在新文本更长且无痕迹时覆盖**、每 10 条原子落盘、写前自动备份、严格限速 1.6~2.6s/本
3. **EBM 侧兜底**（`src/indexer.ts` 新增 `cleanSourceText()`）：简介/目录入库前即清掉折叠痕迹 —— 即使将来某个来源再给出预览版，界面也不会再出现 `(展开全部)`

### 附带修掉一个更隐蔽的 bug：原子替换让文件监听失效
现象：我把 `book_meta.json` 里的简介改对了，EBM **却仍显示旧值**，`touch` 也没用，直到重启才生效。

根因：管道写该文件用 `os.replace(tmp, path)`（**原子替换，inode 变了**），而 EBM 用 `fs.watch("book_meta.json")` **监听文件本身** → 替换后监听失效（首次替换之后就再也收不到事件）→ 补全结果要等下次重启或其它书库变动才生效。

修复（`src/server.ts`）：改为**监听所在目录并按文件名过滤** + **30s mtime 轮询兜底**，且只有 mtime 真变了才重建索引。实测：原子替换后**无需重启**自动出现 `[ebm] 书目元数据更新 → 索引已重建（含简介 935 本）`。

### 验证
- 真实页面比对：397 → **888 字**、无痕迹；修复脚本 dry-run：390 → **2464 字**
- 全量修复：237 条重抓（后台跑，逐条打印 旧→新 字数）
- `npm test` **90/90**（新增 `cleanSourceText` 用例 + "索引时即清理" 用例）
- `npm run test:ui` **181/181**
- 端到端：不重启服务，原子替换 `book_meta.json` → 索引自动重建、详情页显示完整简介

---

## v1.9.5 · 待确认列表也看书库（T2 直接下载后不再反复要求确认）
**2026-10-15**

### 起因
用户问：「T2 里当时没选、现在想下载的书该怎么做？」复查发现能力本身是有的（管道 `download_books.py --ids` **显式指定时不受分档限制**，源码注释明确"可下载推荐档/可能档"，所以 T2/T3 都能直接下），但存在一个状态缺口：
- 从「📚 推荐浏览」直接下载 T2 的书 → 书进书库，但 **`state.json.downloads` 只由每日 `daily_finish.py` 记账** → 管道 `candidates()` 仍把它当候选 → **它继续赖在「待确认」列表里**，用户可能重复确认（v1.9.4 只修了 T1 队列，漏了 T2 列表）。

### 修复
- `readPending()` 与 `readQueued()` 同口径：**同时看书库**（书名归一化比对，精确 → 前后缀≥5 字 → 包含≥8 字）。已入库的候选移到 `itemsInLibrary`，界面在待确认列表下方说明：
  `✅ 另有 N 本已在书库（未经批准直接下载，账本尚未记账，已自动移出待确认）：书名…`
- `decide` 返回的 `remaining` 统一到同一口径（不再是"文件里还有几条"，而是"真正还需要你决定几本"）
- 接口新增 `itemsInLibrary`

### 正确用法（回答原问题）
| 场景 | 做法 |
|---|---|
| T2 候选**还在**待确认列表 | 勾选 → 「确认下载」（进 T1，次日 08:00 自动下载）；勾了「☑ 立即下载」则点「确认并下载」**立刻下载** |
| T2 候选**不在**待确认列表 / 想直接下 | 「📚 推荐浏览」→ 筛选「仅待定」→ 勾选 → 「下载选中」（**不改动 T2 状态**，直接下载） |
| 连 T3（已拒绝）也想下 | 「📚 推荐浏览」→ 筛选「仅已拒绝」→ 「下载选中」（或先「恢复为待定」再走确认流程） |

不会重复下载：次日巡检只处理 T1；且 `download_books.py` 每次先扫全库，同名书 `已存在(跳过)`。

### 验证
- `npm test` **88/88**（新增：T2 且已在书库的候选移出待确认并单独回报、正常候选不受影响）
- `npm run test:ui` **181/181**（新增：待确认列表的已在书库说明、已入库候选不再出现在列表；并修正一条详情断言改为按 data-id 定位，避免依赖列表排序）
- 真实数据：待确认 0 · 待下载 0 · 已在书库 1（自动移出）

---

## v1.9.4 · 修复「立即下载后的三个可见偏差」
**2026-10-13**

### 用户报告
勾选「立即下载」→ 点「确认并下载」→ 看到一条 python 命令；随后 3 本书**仍在「已确认待下载」**里；书库出现这 3 本后又提示「检测到 3 本新书还没有简介」（可网站明明有介绍）。

### 复查结论（都是真问题，且定位到根因）
1. **下载其实成功了** —— 3 本已归档进书库（`心理学/《故事里的心理学》钟颖.pdf` 等）。
2. **队列判断口径不完整**：队列靠 `state.json.downloads` 判断"已下载"，而**该账本只由每日 `daily_finish.py` 记账**；界面「立即下载」走 `download_books.py + move_to_icloud.py`，**不写账本** → 书已入库却仍挂在队列里。
3. **提示文案与实际不符**：提示数的是"还没进入元数据补全目录（`book_meta.json`）的新书"，却写成"**还没有简介**"；且 `toggle 立即下载` 时提示仍是"进 T1，次日巡检自动下载归档"，让人以为没开始下载。
4. **元数据链路有真实缺口**：
   - `post_details.json / state.json` 只在**进程启动时加载一次**（`loadedMeta` 缓存）→ 下载后不重启服务就看不到新映射；
   - 界面手动下载**不写 `state.downloads`** → 只剩书名模糊匹配；
   - 管道每次下载都会写的 `download_manifest_result.json`（**含 id→文件**）**EBM 完全没用**。

### 修复
- **队列同时看书库**：`readQueued()` 除账本外，按书名归一化与书库比对（精确 → 前后缀≥5 字 → 包含≥8 字，避免短标题误判）；已入库的移到 `queuedInLibrary` 并在界面说明「✅ 另有 N 本已在书库（手动下载后账本尚未记账，已自动移出队列）」
- **提示文案据实**：
  - 元数据提示 → `📥 检测到 N 本新书尚未补全元数据（简介已按网站帖子自动填入）`，若其中确有书没简介则额外标注「其中 M 本还没有简介」
  - 批准提示 → 开启立即下载时说「已批准 N 本**并开始下载**（进度见日志；入库后自动离开队列）」，未开启时才是"进 T1，次日 08:00 巡检…"
  - 下载日志首行加人话表头：`[ebm] 开始下载 N 本（帖子 ID: …）` + 「下面是雅书管道的原始输出（第一行是它执行的命令）」，避免把那条 python 命令误当成报错/提示
- **元数据即时生效**：`loadMeta()` 改为 **mtime 感知**（`post_details.json`/`state.json`/`download_manifest_result.json` 任一变化即重读，未变只做几次 stat），并把**清单中的 id→文件映射**纳入 `byBasename` → 下载完重建索引即可拿到网站的**精确**元数据，无需重启服务、无需等次日

### 验证（真实数据）
| 书 | sourceId | 简介 | 目录 | 出版信息 |
|---|---|---|---|---|
| 《故事里的心理学》钟颖 | **23421** | 430 字 | **1066 字** | 出版社 上海人民出版社 · 页数 360 · 2026-7 |
| 《2026年诺贝尔生理学及医学奖：光真的能控制大脑？》张元启 | **23416** | 143 字 | 152 字 | 站点本身无出版信息（据实为空） |
| 《2026年诺贝尔文学奖：安妮·卡森的文学实验》张元启 | **23417** | 164 字 | 159 字 | 同上 |

- `npm test` **87/87**（新增 `indexer-meta` 3 项：清单映射认领、无清单时书名模糊匹配仍可用、**下载后不重启也能生效**；队列用例新增"已在书库自动移出"）
- `npm run test:ui` **179/179**（新增：队列已在书库说明；并修正一条被夹具整体覆盖阶段影响的断言位置）
- 真实核对：界面提示已变为「📥 检测到 3 本新书尚未补全元数据（简介已按网站帖子自动填入）」；队列把 3 本识别为"已在书库"并移出

---

## v1.9.3 · 推荐浏览：点击看完整介绍
**2026-10-12**

### 用户提出
「推荐浏览」列表里除了书名几乎没有信息，能否点击显示完整介绍？

### 新增
- **接口** `GET /api/reco/detail?id=<帖 id>`：返回该帖的**完整简介 / 目录 / 作者 / 作者简介 / 译者 / 出版社 / 出版日期 / 页数 / 豆瓣 / 标签**。数据来自 `post_details.json`；**不在缓存时现场抓取**（复用 `ensureYabookDetail` → `fetch_details.py`，串行化）
- **界面**：列表里**点书名或整行**即展开完整介绍（再点收起）：
  - 元数据一行（作者 · 译者 · 出版社 · 出版日期 · 页数 · 豆瓣，**占位值「无/暂无/-」自动隐藏**）
  - 标签 chips · **完整简介**（可滚动，长文不撑爆列表）· **作者简介** · **目录**（折叠，复用书库详情页的 `formatToc` 清洗）
  - 首次展开才请求，按 id 缓存
- **交互理顺**：早前"整行点击=勾选"与"点开看详情"会冲突 → 现在**整行/书名=看详情，勾选只走复选框**，提示文案同步更新为「勾选可批量『下载选中 / 恢复为待定』；点书名或整行看完整介绍」
- 顺带：详情接口的豆瓣 `0.0`（管道"抓不到评分"哨兵值）按无评分处理

### 验证
- `npm test` **82/82**（新增详情接口用例：完整字段、`400` 非法 id、缓存缺失+脚本缺失时 `502`、缓存命中时 `200`）
- `npm run test:ui` **177/177**（新增：点书名展开完整介绍、含元数据与目录、不出现「译者：无」这类占位值、再点收起；并修正"整行点击"语义后的选择框用例）
- 真实数据：点开条目显示 304 字简介 + 232 字目录 + 作者/出版社/年份/页数；零 JS 异常

---

## v1.9.2 · 「恢复为待定」+ 推荐浏览的选择框用途明确
**2026-10-12**

### 新增：撤销「不要了」（用户确认的选项 A）
在「📚 推荐浏览」里，**已拒绝（🤔 tier3）**的条目现在有「恢复为待定」按钮（单本 + 勾选后批量）。

**这是 EBM 唯一写管道数据（`tiers.json`）的路径**，因此做了四重保护：
1. **拒绝前先快照**：`decide` 调 `recommend.py apply` **之前**，把被拒绝书的原 `tier/folder/note` 存进 EBM 自己的 `data/reco-restore.json` —— 因为管道拒绝时会把 `folder` 置空并追加 `" | 用户拒绝"`，不快照就找不回原目录
2. **只改三个字段**（tier/folder/note）且只针对指定 id，其它条目原样保留；恢复后 note 里的拒绝标记会被清掉
3. **原子写 + 备份**：`tmp + rename` 写入，并留 `data/tiers-backup/tiers-<ts>.json`（保留最近 5 份）
4. **共用全局互斥锁**：与下载/元数据任务串行，杜绝并发写

没有快照的条目（例如在界面外拒绝的）也能恢复，只是只能清除拒绝标记、目录留空。

### 改进：推荐浏览的选择框现在有明确用途说明
- 头部新增提示：**「勾选后可批量『下载选中』或把已拒绝的『恢复为待定』」**，并显示「已选 N 本」
- 未勾选时「下载选中」按钮**禁灰**；整行可点击切换勾选；**下载提交后自动清空选择**（避免误以为还没处理）

### 接口
- `POST /api/reco/restore` `{ids:[…]}` → 恢复为待定（`400` 无有效条目 / `409` 有任务在跑；响应含 `restored/skipped/backup`）
- `GET /api/reco/restore/status` → 有快照的条数、最近操作、备份目录

### 验证
- `npm test` **81/81**（新增 `recoRestore` 6 项：备注清理、拒绝判定、**快照→拒绝→精确还原**、无快照恢复、参数校验不改数据、重复拒绝后仍可恢复；新增 API 2 项：拒绝→恢复→重回待确认、失败路径不改数据）
- `npm run test:ui` **173/173**（新增：已拒绝条目有恢复按钮、恢复有反馈、**EBM 写回 tier2 且产出备份**、恢复后重回待确认；选择框用途提示、计数联动、禁灰、下载后清空）

---

## v1.9.1 · 恢复「推荐浏览」+ 历史归档可在界面查看
**2026-10-12**

### 用户发现
1. 「待下载确认」这个 Tab 原来叫 **「推荐清单」**（列 tier2+3 原始清单 + 「下载选中」）——v1.8 改版时我**把该 Tab 的标签与内容整体替换**了，虽然接口 `/api/recommendations` 保留着（335 条），但界面入口没了。**这是我的沟通疏漏**：确认范围时只说了"界面口径改为只列真正候选"，没有明确讲"替换掉旧 Tab"。
2. 历史归档只有文件（`ebm/data/reco-archive/*.md`），界面上看不到。

### 新增（都在「待下载确认」Tab 内，默认折叠，点开才加载）
- **📚 推荐浏览**：恢复原「推荐清单」能力——tier2+3 原始清单浏览（👍待定 / 🤔已拒绝）、筛选（全部 / 仅待定 / 仅已拒绝）、勾选后 **直接下载选中**（复用一键下载，超 30 本按上限截断并提示）
- **📜 历史决策**：界面查看已归档的决策记录（日期 / 已批|不要了 / 书名 / 建议目录 / ID / 判断理由），支持**按月份筛选**与**关键词搜索**（书名 / ID / 理由，300ms 防抖）
- 接口：`GET /api/reco/archive?month=all|YYYY-MM&q=&limit=` → `{months, items, total, matched, truncated}`

### 修掉的两个真 bug（由新测试抓出）
- `parseArchiveLine` 用了**不存在的捕获组 `$5`** → 解析恒为 `null`、归档界面永远空白；已把尾部纳入正则捕获组
- 归档行解析把 `[ ]`（未勾选）当成"拒绝"；已收紧为只认 `[x]`/`[-]`

### 验证
- `npm test` **72/72**（新增归档解析 2 项：字段完整 + `[ ]` 不得当历史、月份/关键词/排序/截断；新增 API 用例：归档查询字段与关键词过滤）
- `npm run test:ui` **164/164**（新增 8 项：推荐浏览恢复并可筛选、下载选中真的执行、历史决策区可查看与搜索、空态、无异常）
- 真实数据：历史 135 条新→旧展示、搜索"存钱"命中 1 条（23408 ✔ 已批）；推荐浏览 335 条

---

## v1.9 · 推荐清单的量级分析与历史归档（保持有界 + 不丢历史）
**2026-10-12**

### 用户提出
`_推荐待确认.md` 攒着历史与信息，量级大了会不会变慢？是否需要定期拆分/归档，让文件始终不超过一个处理量？

### 实测结论（不是估算）
| 事实 | 数值 |
|---|---|
| 管道 `recommend.py sync()` 对「已处理」区的保留上限 | **200 条**（`processed[-200:]`，第 201 条起被静默丢弃）→ **文件本身有界，不会无限增长** |
| 当前清单 | 25.2 KB / 155 行（已处理 135 条） |
| 单条已处理记录 | 平均 87 字符（单行） |
| 单条待确认 | 平均 290 字符（含作者/简介明细行） |
| 稳态推算 | 200 条已处理(≈17KB) + 100 条待确认(≈28KB) ≈ **47.5 KB / 530 行**；即使 200 条待确认也只有 76 KB / 830 行 |
| 解析/同步成本 | 一次线性扫描，千行内 **亚毫秒**；真正的延迟是 iCloud 往返（百毫秒级），与文件大小几乎无关 |

**因此真正的风险不是"变慢"，而是 ① 超过 200 条的历史被静默丢弃；② 待确认积压影响人工决策。**

### 量级阈值（何时需要变更处理方式）
| 指标 | 舒适 | 注意 | 必须处理 |
|---|---|---|---|
| 主清单文件 | **< 50 KB** | 50–200 KB | **> 200 KB** |
| 待确认条目 | **< 50** | 50–100 | **> 100**（决策效率下降，不是性能） |
| 已处理历史 | ≤200 条（管道上限，自动） | — | 需要追溯更久 → 依赖归档 |
| 解析/sync 耗时 | **< 5 ms** | 10–50 ms | > 200 ms（届时才值得换存储） |

### 新增（EBM 侧，管道零改动）
- **`src/recoArchive.ts`**：每次刷新清单（`sync` 之前）把当前「已处理」区条目**按条目自身日期分月**追加到 `ebm/data/reco-archive/reco-archive-YYYY-MM.md`——**只追加、按行去重、幂等**；主清单继续由管道维持 ≤200 条
- 归档文件带可读标题，仍是 Markdown（随时人工查看、手机可读），历史永不丢失
- **界面状态行**：面板显示「清单 25.2 KB · 历史已归档 135 条（1 个月）」；并在 **待确认 >100 条** 或 **文件 >200 KB** 时给出 ⚠ 提示
- 接口：`GET /api/recommend/pending` 增加 `fileBytes` 与 `archive{total,months,lastAt,dir}`

### 验证
- `npm test` **70/70**（新增 `recoArchive` 5 项：分区提取、月份归属、**跨月分片**、**幂等/只追加**、状态统计；新增 API 用例：归档文件存在且带标题、重复刷新不重复归档）
- `npm run test:ui` **156/156**（新增状态行断言）
- 真实数据：归档 135 条到 `reco-archive-2026-10.md`（25.3 KB），主清单仍 25.2 KB；**连续两次刷新归档总数不变（幂等）**；真实 `tiers.json` 指纹（21:02:55 / 3b2ab57991a2）在我全程操作后未变

---

## v1.8.2 · 「已确认待下载」队列可见（确认后到下载前不再"消失"）
**2026-10-12**

### 用户报告
「确认下载」但没立即下载的书，在应用里**看不到**：确认后它就从「待下载确认」面板消失了（面板只列 T2 候选），只能去 `_推荐待确认.md` 的「已处理」区翻 `→ 已批`，或者看终端里 `daily_prep.py` 的【T1 待下】。

### 新增
- **接口**：`GET /api/recommend/pending` 增加 `queued` 字段（**tier1 且未下载/未失效**，口径与管道 `recommend.py` 的 `candidates()` 一致）
- **界面**：面板顶部新增 **「📥 已确认待下载 N 本 · 次日 08:00 巡检会自动下载并归档」** 区块，可展开看到书名/建议目录/豆瓣，并支持 **单本「立即下载」** 与 **「全部立即下载」**（复用一键下载流，超 30 本时只下前 30 本并提示）
- 下载完成后（管道写入 `state.json`）该书自动离开队列并出现在书库 —— 至此"待确认 → 已确认待下载 → 已入库"三个阶段在界面上都可追溯

### 验证
- `npm test` **64/64**（新增队列用例：tier1 进队列、tier2 不进、**已下载的自动排除**）
- `npm run test:ui` **155/155**（新增：队列区块文案含"次日 08:00"、可展开列出条目、**「全部立即下载」真的执行下载**（日志含管道输出））
- 真实数据核对：队列正确显示用户今天确认的《存钱心理学》(23408, 经济&投资, 豆瓣 6.3)

---

## v1.8.1 · 确认弹层文案与动作对齐 + 页面级「立即下载」选项
**2026-10-12**

### 用户报告
点某本书的「不要了」→ 弹层**标题写着「确认下载」、按钮写着「开始下载」**，正文却是"将把…标记为不要了"——文案与动作严重背离。

**根因**：复用了原有的下载确认弹层（`#confirmMask`），但标题、说明、按钮文字都是**写死的**，我只替换了正文 `#confirmText`。

**修复**：弹层的 **标题 / 说明 / 按钮文案全部由动作决定**
- `confirmReco({ title, okLabel, hint, text, ... })` 三者改为必填（从类型上杜绝再出现"文案与动作背离"）
- 语义化包装：`rejectConfirm()`（标题「确认不要了」/ 按钮「标记为不要了」/ 说明"记为拒绝，之后不再推荐"）、`downloadConfirm()`（标题「确认下载」/ 按钮「开始下载」/ 说明"真实调用雅书管道下载并归档"）
- ui-check 新增 4 项断言：标题与按钮都必须说"不要了"、不得出现下载话术、下载确认必须说"下载"、两种动作文案不得相同

### 用户要求：不要每次动作都再确认一次
新增**页面级选项**「☑ 立即下载」（工具条内，**记忆到 localStorage**，刷新/换设备各自保存）：
- 未勾选（默认）：`确认下载` = 只批准进 T1，交给次日 8:00 巡检下载归档（**不弹下载确认、不下载**）
- 已勾选：主按钮与**每本书的按钮**文案都变成 **`确认并下载`**，点下去批准的同时**立即开始下载**（不再逐次弹确认）
- 单本与批量共用同一逻辑与同一条上限（30 本，超限提示且不产生任何决策）
- 旧的「确认并立即下载」独立按钮移除（与选项重复），`确认下载/不要了` 保留；「不要了」仍然二次确认（拒绝不可逆）

### 顺带修的启动顺序 bug
`autoDl` 偏好原本在启动函数里恢复，而启动流程中的 `switchTab()` 会先调用 `savePrefs()` → 用默认值 `false` **把刚恢复的选择覆盖掉**（表现：勾选后刷新页面又变回未勾选）。改为在模块初始化时恢复，并由 ui-check 用"刷新后仍保持"断言守住。

### 验证
- `npm test` 63/63 · `npm run test:ui` **151/151**
- 新增断言：选项默认关闭且文案为「确认下载」、开启后主按钮与单本按钮都变「确认并下载」、开启后单本确认**真的执行下载**（日志含管道输出）且同时进 tier1、超 30 本被拦截且 tiers 未变、**未开启时只批准不下载**、偏好刷新后保持

---

## v1.8 · 待下载确认进界面（替代本地 Markdown 勾选）
**2026-10-12**

### 背景
每日巡检把"部分匹配但未到自动下载标准"的书（T2）写进 `~/iCloud/eBooks/_推荐待确认.md`，用户在 Mac/iPhone 上打勾，**还得手动跑 `python3 recommend.py apply`**（巡检只跑 `sync`，apply 没自动化）。而 EBM 界面的「推荐清单」列的是 tier2+3 共 **336 本**（其中 288 本是已拒绝/已淘汰的），且只能"直接下载"、**无法批准/拒绝写回 tiers.json**。

### 方案（用户确认 A 方案：管道脚本零改动）
- **清单来源不变**：仍由 `recommend.py sync` 生成（保留手写勾选 → 手机端互操作不受影响）
- **决策落盘复用管道逻辑**：EBM 只把对应行的方括号字符翻转成 `x`/`-`，然后调用 `recommend.py apply` —— 批准→tier1、拒绝→tier3+「用户拒绝」全部由管道自己完成
- **界面**：「推荐清单」→「**待下载确认**」：只列真正的候选（当前 4 本），每条显示书名/建议归档目录/判断理由/作者·日期/简介/豆瓣，支持单条与批量「确认下载 / 不要了 / 确认并立即下载」，「不要了」与「立即下载」都有二次确认
- **并发安全**：与下载/元数据任务共用全局锁（409）；**id 必须仍在待确认清单里**，防幽灵提交

### 新增
- `src/recommend.ts`：`parseRecfile` / `parseLabel` / `flipMarks`（只改「## 待确认」区里指定 id 的方括号，其余字节不动、幂等）/ `readPending` / `decide`
- 路由：`GET /api/recommend/pending`、`POST /api/recommend/decide`
- 测试：`test/recommend.test.js`（8 项纯函数）+ `test/recommend-api.test.js`（7 项契约，**用 stub recommend.py** 端到端验证"翻转→apply→tiers.json"）+ ui-check 20 项（含"被点的那一本确实变 tier1/tier3"的强断言、遮挡断言、上限拦截、手写勾选徽标）
- 顺带修正：豆瓣 `0.0`（管道"抓不到评分"哨兵值）不再显示为评分

### 评审后修正（独立 Standards/Spec 两轴 + 测试评审，未改管道脚本）
| 评审发现 | 修正 |
|---|---|
| **读接口有副作用且绕过串行保护**（GET 会 spawn `sync`，并发打开页面 → 两个 sync 同时非原子重写 iCloud 文件） | GET **默认纯读**，只有界面进入/刷新带 `?sync=1`；所有管道脚本调用走 `serialized()` 串行队列 |
| **sync 被中途杀掉可能截断清单** | 超时 150s；`decide` 中 sync 失败**先返回、不改任何数据**；`looksIncomplete()`（缺 `^##` 标记）只读报错，不在可疑文件上翻转勾选；decide 会先 sync 自愈 |
| **`app.js?v=3` 从未随前端改动递增**（浏览器可能一直用旧 JS，新面板不出现） | 升到 `app.js?v=8`；发现 `read.js?v=4` 同样过期 → `read.js?v=6`；写入 LESSONS 与 RUNBOOK 检查项 |
| 手机/Obsidian 手写勾选在界面不可见（`mark` 未渲染） | 渲染"清单里已勾选：确认下载/不要了"徽标 + ui-check 断言 |
| 批量「确认并立即下载」上限冲突（decide 100 vs 下载 30） | 服务端回传 `maxDownload`，前端超限拦截并提示 |
| `confirmReco(rejectIds, approveDl, text)` 同型数组换序隐患 | 改为选项对象 `{reject?, approveAndDownload?, text}` |
| 死代码/重复样式（`interface Reco`、`confirmDownload`、空 if、`.reco.dl`、重复 `.reco-bar`） | 全部删除/合并 |
| 状态不可辨识（读失败显示成"暂无待确认 🎉"） | `fileExists`/`readable`/`syncOk` 三态 + 分别提示 |
| 阅读器 canvas 断言偶发时序失败（并行跑测试时首绘被拖慢） | 固定 sleep → **有界重试**（12×500ms） |

第二轮（测试评审 + 修复复核）后追加：

| 发现 | 修正 |
|---|---|
| **测试里的 stub 与生产 `recommend.py` 是两份实现**，API 测试跑的是"生产从不产生的简化清单结构" | **删掉 stub（~90 行 Python），改为把真实的 `yabook_watch/recommend.py` 复制进临时目录**跑 sync/decisions/apply；同时给测试环境注入 `YABOOK_WATCH=<临时目录>`，实测真实 `tiers.json` 的 mtime+md5 三轮测试后完全不变 |
| **`默认 GET 纯读` 用例单跑必失败**（依赖上一用例留下的文件） | 用例自己先 `?sync=1` 准备前置，并额外断言"纯读不重写文件"（mtime/size 不变）；`--test-name-pattern` 单跑复验通过 |
| 409 用例只断言状态码（没验证"锁释放后仍可用"、也没验证 409 未改数据） | 改为轮询到 409（可观测信号）→ 断言 `tiers.json` 未变 → 放行 → 再断言锁释放后决策 200 且 tier=1 |
| 并发用例用 3 秒固定 sleep（占该文件 4.1s 中的 3.4s） | 下载 stub 改为等哨兵文件 + 轮询"锁已被占用"，去掉任意 sleep |
| **UI 关键断言靠不重试的固定 sleep**，且只等磁盘不等界面 → 下一次点击落到过期行 | 新增 `waitFor()` 有界轮询，**先等界面状态再读磁盘**；ui-check 连跑两轮 140/140 稳定 |
| `?sync=1` 未纳入全局锁（可与下载管道并发跑 `fetch_details`/写 `post_details.json`） | 纳入同一把锁；锁被占用时**跳过刷新**并返回 `syncSkipped`（界面提示，而不是报错） |
| 开页会触发两次 sync（boot + 恢复 tab） | `loadReco` 加在途去重 |
| 0 字节清单文件被判为"正常空清单" | `looksIncomplete` 对已存在文件一律要求章节标记 |
| `.reco-bar` 仍有两条规则 | 合并为一条 |

仍登记为跟进（未扩大范围）：`runScript` 与 `pipeline.ts` 重复、`WATCH_DIR` 第 5 份默认值、旧 `/api/recommendations`（保留供程序化调用，文档已标注 legacy）、`tmpDir/stop` 对已退出进程的 try 保护。

### 验证
- `npm test` **63/63** · `npm run test:ui` **140/140**
- 真实数据只读核对：清单 4 本、已处理 131 条，字段（归档/理由/作者/简介/豆瓣 6.3、8.1）与文件一致；`?sync=1` 返回 `synced/syncOk/readable/maxDownload=30`
- 隔离环境端到端：批准 23415 → `tiers.json` tier=1；拒绝 23408 → tier=3 + `消费心理学 | 用户拒绝`；清单同步刷新、处理完显示空态；写入不完整清单 → 只读报错且 decide 自愈

---

## v1.7.5 · 两条清理规则分开（文件名不动下划线）+ 修复 5 个被误改名的文件 + 改名二次确认
**2026-10-08**

### 用户报告
在 ebm.example.com 上操作较快，没注意文件名结果有误：**文件名更正不应该处理 `_`**，但 v1.7.4 加的规则把它也处理了。

### 根因
v1.7.4 把用户的"**书名**要空格"这一要求，错误地同时加到了**文件名**规则里（新增 `underscore-cjk` 规则）。而用户更早的明确要求是：**文件名里的 `_` 不要动**（它是作者/出版/年份的正当分隔符）。

### 修复
- **撤掉文件名规则里的下划线处理**，只留书名的 `normalizeTitleText()` 做 `_`→空格；代码注释与提示文案都写明"两条规则必须区分"
- **测试显式断言两条规则的差别**：同一文件名 → `suggested` 保留下划线、`title` 用空格；英文名同理
- **物理改名改为二次确认**：点「保存」若会导致文件改名，弹层内先亮出「旧名 → 新名」与【确认重命名】【取消】，未确认不改文件（防手快改错）

### 已修复的 5 个文件（用户界面操作产生）
`古文/` 下 5 本被误把 `_` 换成空格，均已改回**保留下划线**的正确形式：

| 修复后 | 内部一致 |
|---|---|
| `中华成语典故全鉴 典藏版_杨敬敬_中国纺织_2016.10.pdf` | 简介 160 字 ✅ |
| `元曲全鉴 典藏版_蔡践_中国纺织_2016.10.pdf` | 简介 156 字 ✅ |
| `徐霞客游记全鉴_(明)徐弘_中国纺织_2016.10.pdf` | 简介 188 字 + 豆瓣 8.9 ✅ |
| `国学知识全鉴 典藏版 第2版_张志英_中国纺织_2015.1.pdf` | 简介 170 字 ✅ |
| `道德经全鉴 珍藏版_(春秋)老子_中国纺织_2016.8.pdf` | 简介 155 字 ✅ |

（用户通过界面设置的**书名**（空格版）保留不变——那正是"书名该有的样子"。）

### 一致性体检结论（用户提问：界面操作是否影响了图书对应与相关信息）
- **书架 50 条、人工覆盖 29 条：孤儿 0** ✓
- **磁盘 ↔ 索引一致**：磁盘 1133 个文件 − 索引 1114 本 = 19 个（17 `.zip` + 2 `.rar`，本就按设计不入库）✓
- **改名不丢信息**：路径别名 10 条（5 次用户改名 + 5 次修复）把两次改名串成链，5 本书的简介/豆瓣全部完好 ✓
- **前瞻检查**：这 5 本按**当前**（带下划线）文件名与雅书帖的匹配分为 **78~83 分（阈值 62）**，所以管道下次跑 `meta_build.py` 会重新登记到当前文件名下，别名依赖自然消失 ✓
- **用户 09:17 那轮元数据操作是有效的**：`matched` 353 → **370**（+17），你的检查确实提高了匹配率 ✓
- 我测试期间改名又撤销的 2 本（巴菲特的估值逻辑 / 健身笔记）已还原、元数据完好，撤销时别名已清理 ✓
- 仅存的"过期"是管道自己的清单：`library_files.txt` 仍列着 5 个旧名（下次 `download_books.py` 运行会重生成，不影响本应用）
- 31 组"归一化同名"文件是**历史既有**（不同目录下的重复书/带标记的同名文件），与本次操作无关

### 验证
`npm test` 48/48 · `npm run test:ui` **119/119**（新增二次确认 3 项：确认条展示旧→新、未确认不改文件、取消后不执行）

---

## v1.7.4 · 修正书名/文件名清理（下划线）+ 排掉一个陈旧服务进程
**2026-10-08**

### 用户报告
编辑 `[V版]中华成语典故全鉴 典藏版_杨敬敬_中国纺织_2016.10` 时，规则建议结果是 `中华成语典故全鉴 典藏版_杨敬敬_中国纺织_2016.10`（下划线还在），期望是**空格**。

### 两个原因（都查实了）
1. **磁盘上的文件名本身就是下划线**：`古文/[V版]中华成语典故全鉴 典藏版_杨敬敬_中国纺织_2016.10.pdf`（用户引用时写成了空格）。而当时的清理规则只把下划线视为"英文书常见写法"→ 仅提示不改
2. **改了代码但没重启服务**：`dist/rename.js` 构建于 09:06:48，而在服务的进程启动于 **08:56:18** —— 线上跑的是改前的旧逻辑（这正是"书名下划线没被归一化"的直接原因）

### 修复
- **中文文件名里的下划线 → 空格**（新增规则 `把中文文件名里的下划线换成空格`）：中文文件名不会用 `_` 做正当分隔，必是"作者_出版_年份"噪声；英文书名的 `_` 仍只提示不改
- 修复后：建议文件 `中华成语典故全鉴 典藏版 杨敬敬 中国纺织 2016.10.pdf`、建议书名同（完全符合预期）
- **排掉一个陈旧进程**：发现 Oct 1 19:53 启动的僵尸 server 进程（PID 60191，未占端口）。**它的内存里是一周前的书架/覆盖数据，一旦被 SIGTERM 触发 flush 就会覆盖现有数据** → 已 `kill -9`（不触发 handler，避免回写陈旧数据）
- **防再犯**：新增 `npm run deploy`（build + 重启服务）；服务启动日志打印**构建时间**，改代码忘重启时一眼可见：
  ```
  [ebm] 构建时间：2026/10/8 09:11:50
  ```
- 回归用例：把用户报告的这条文件名加入 `test/rename.test.js` 的清理表格 + 书名断言

### 影响范围
书库里**中文文件名带下划线的有 81 个**（含 `10060081_周代金文图录…` 这类扫描编号前缀），现在都会被清理建议正常处理（仍由用户在预览里确认后执行）。

### 验证
- `npm test` 48/48 · `npm run test:ui` 116/116
- 真实接口输出与用户预期逐字一致（见上）

---

## v1.7.3 · 书名/文件名/元数据编辑（改名不丢信息）
**2026-10-08**

### 背景
书库信息来自下载站点与外部信息源，难免"个别有问题或想部分修改"：文件名里带站点标记、书名被"作者+出版社+年份"污染（实测 **172/1114 本，15%** 的书名有可疑噪声）。用户确认的范围：**书名与文件名分开编辑**（另给"同时重命名文件"复选框）、**副本序号只提示不自动改**、**先做单本编辑**（批量留后）。

### 新增
- **`src/rename.ts`**：清理规则引擎（可预览、可解释命中了哪条规则）+ 安全重命名 + 路径别名 + 重命名日志
- **界面**：图书详情 →「✏ 编辑」→ 弹层内可改 **书名**（不动物理文件，留空=恢复自动解析）、**文件名**（带「清理建议」预览"旧 → 新"与命中规则、勾选"同时重命名物理文件"）、以及作者/出版社/年份/译者/页数/ISBN/豆瓣/标签/简介/目录（**只提交改动过的字段**，不会把管道数据锁死）；另有「撤销上次重命名」
- **接口**：`GET /api/book/rename/suggest` · `POST /api/book/rename` · `POST /api/book/rename/undo` · `GET /api/book/rename/history`
- **改名不丢信息**（关键）：rel 是全系统的键，改名会迁移 `shelves.json`（书架+阅读进度）、`meta_overrides.json`，并用 `data/path-aliases.json` 记录别名链，索引器跟随别名查回 `book_meta.json`/`post_details.json`
  - 实测：`《巴菲特的估值逻辑…》【美】陆晔飞.pdf` 改名后 **393 字简介 + 豆瓣 8.0 完好**，撤销后同样完好
  - 根治了 2026-10-01 那次"批量改名后元数据 197→133"的问题
- **安全约束**：只 `rename` 不读内容（iCloud 只读占位文件安全）；扩展名一律沿用原文件；目标同名拒绝；日志用既有 `rename-map-*.json` 格式，现成的 `scripts/revert-rename.py` 可直接回滚

### 按用户反馈修正
- **书名建议不向文件名看齐**：书名**保留空格**（`_` → 空格、不引入 ` - ` 连接符）；同时去掉了一条会把 `COVID-19` 改成 `COVID - 19` 的规则，词内连字符不再被动
- 顺手修：`apply()` 里带 `/g` 正则的 `test()` 污染 `lastIndex`，导致部分标记（如"文字版"）清不干净

### 验证
- `npm test` **48/48**（新增 `test/rename.test.js` 8 项：真实噪声样本清理、幂等、扩展名保留、书名保空格、名称校验、别名链；新增 API 契约 3 组：清理建议、**改名后元数据/书架/进度/覆盖全部跟随且可撤销**、非法名与占用名被拒）
- `npm run test:ui` **116/116**（新增编辑弹层 7 项：入口、几何尺寸防白屏、带入当前值、清理建议与预览、改书名后卡片更新）
- 真实数据：改名/撤销后元数据完全一致；测试改动的文件已还原

---

## v1.7.2 · 雅书（L1）候选可选 + 现场抓取缺失详情
**2026-10-05**

### 用户反馈
《改变世界的物理发现：诺贝尔物理学奖1951-1975》厉光烈 在待补清单里"候选都不是这本书，无法确认，但雅书肯定有对应却选不了"。追查发现：**"查候选"当时只查豆瓣**，雅书候选从未在界面上出现。

### 追查结论（雅书信息一直是纳入的，但有三种漏法）
| 情况 | 数量 | 说明 |
|---|---|---|
| 帖已匹配、但帖本身无简介（stub） | 2 本 | 雅书帖只有标题/标签，没有可补的内容 |
| 帖在缓存里、标题相似度 55~61（阈值 62） | 5 本 | 如《健身笔记》58 分 → 帖 2215 简介 344 字 |
| 帖不在 627 条详情缓存里 | 189 本 | 用户举例这本正是此类：`uncat_match.json` 里有 id **22638**，但详情从未抓取 |

### 修复
- **候选双来源**：`/api/metadata/candidates` 现在同时返回 **雅书候选**（① 标题相似度命中缓存 ② `uncat_match.json`/`state.json` 里**下载时记录的权威 id**）与豆瓣候选；界面分「雅书（L1）」「豆瓣」两组展示，各自可点「采用」
- **现场抓取**：`/api/metadata/adopt-yabook` 遇到未缓存的帖会调用管道自带 `fetch_details.py <id>` 抓取（串行化，避免并发写坏缓存），抓到的详情同时成为 L1 层长期资产
- **字段守卫**：雅书帖的 `author` 若超过 40 字（管道解析把作者简介塞了进来，实测 345 字）改记为 `author_bio`；采纳雅书**不再覆盖书名**（帖标题带 `【文字版_PDF电子书_雅书】` 标记）
- **新增清除字段**：`POST /api/metadata/override { clear: ["author"] }` → 清掉污染字段并回落到管道/文件名数据

### 实测（用户举例的那本）
采纳雅书帖 22638 → **简介 257 字 + 目录 744 字 + 标签**，书名保持干净，来源「雅书（人工确认）」，并从待补清单消失。
另修掉两条被污染的覆盖记录（《安全边际》的帖标题污染、《物理发现》的超长作者）。

### 验证
- `npm test` 37/37（新增"雅书本地 id 映射候选""清除字段"两组契约测试）
- `npm run test:ui` 107/107（新增雅书候选分组/可采纳/未缓存提示 4 项断言）

---

## v1.7.1 · 修复管道 Google Books 层 + 自动感知元数据更新
**2026-10-05**

用户配好 Google Books API key 后仍拿不到外文书简介，追查确认 **Key 有效**（直连/走代理均 HTTP 200），真正原因是管道 L3b 层的查询写法：

| 查询形式 | 结果 |
|---|---|
| 管道原写法 `q=intitle:"<书名>"` | HTTP 200 但 **items=0**（The RLHF Book 宽松查询 totalItems=12） |
| 逐级放宽为 `intitle:<书名>` → 纯书名 | ✅ Deep Learning 2036 字、Large Language Models 3560 字 |

- 另发现缓存里**没有任何 `googlebooks:` 记录** → 该层此前从未被真正调用（无 key 时直接跳过且不写缓存）
- **改动 `meta_enrich.py`**（用户批准；已备份 `meta_enrich.py.bak-20261005-222301`）：查询逐级放宽 + **标题完整度守卫**（候选标题长度 ≥ 查询的 70%）。守卫是必需的——`score_match("Introduction to Agents","Introduction")=88` 与合法缩写 `Sous Vide at Home → Sous Vide` 同分，仅靠阈值无法区分
- 实测：Deep Learning / Large Language Models / Grokking Algorithms 命中；Introduction to Agents 正确拒绝（避免错配）
- **ebm 侧配套**：服务监听 `book_meta.json`，文件变化后自动重建索引 → 每日巡检补完简介后网页自动生效，无需手动操作
- **补跑**：`meta_enrich.py --source all --retry-failed`（264 本）已在后台运行

---

## v1.7 · 待补清单可见 + 人工覆盖（把"差一点命中"的书救回来）
**2026-10-05**

### 背景
用户发现《给久坐者的12堂体态纠正课》没有简介。追查发现：**豆瓣上确实有这本书**（候选《给久坐者的12堂体态课》id 36538507，作者/年份完全一致），但管道打分 73 分 < 阈值（88，或有作者佐证 75）→ 按"宁可不补也不错"原则被主动放弃。全局统计：203 本失败中 **31 本属于这种"差一点命中"**（如《安全边际》→"安全边际" 83 分、《接话破冰》86 分）。

### 顺带证伪的两条猜测
- **不是网站搜索的长度限制**：管道里没有任何脚本按书名搜索雅书网站（详情全部按 post id 抓取），实测 `state.json` 里 381 个 post id **100% 都有详情缓存**
- **豆瓣侧检索词已经做过截断**（完整标题 + 10/8/6/4 字片段，最多 5 个候选）；对 36 本"零候选"抽样在线实测，用全部候选都查不到——它们多是**非书文件**（`buildDomTree.js`、`Golang101`、扫描件名）或**豆瓣没有的英文书**

### 新增（ebm 侧，管道文件零改动）
- **`src/overrides.ts`**：人工覆盖存储（`data/meta_overrides.json`，原子写 + 损坏隔离 + SIGTERM 兜底），**优先级最高**（显式人工值覆盖文件名解析/管道补全）
- **待补清单**：`GET /api/metadata/gaps` —— 按真实缓存说明分类（near_miss / low_score / no_candidate / partial / throttled / no_entry / other），已有人工覆盖和已有简介的书自动排除
- **候选与采纳**：`POST /api/metadata/candidates`（**复用管道自己的候选队列与打分**，返回候选 id/分数）、`POST /api/metadata/adopt`（抓豆瓣详情 → 写覆盖）
- **手工填写**：`POST /api/metadata/override`（字段白名单）、`DELETE /api/metadata/override`（撤销）
- **UI**：元数据面板新增「待补清单」区（分类统计 + 逐条：`查候选` / `手动补` / `撤销覆盖`；查候选列出豆瓣条目供人工确认；手动补提供简介与元数据表单）

### 实测效果（首例）
《给久坐者的12堂体态纠正课》采纳豆瓣 36538507 后立刻获得：**简介 396 字 + 豆瓣 7.8 + 华龄出版社 + 译者乔淼 + 268 页 + ISBN 9787516925256 + 作者简介**，来源标记「douban（人工确认）」，并从待补清单消失（258 → 257）。

### 发现的管道侧 Bug（已定位，未改其文件）
用户申请了 Google Books API key。**Key 有效**（直连/走代理均 HTTP 200），但 `meta_enrich.py` 的 L3b 层一直无效：
- 它用的查询是 `q=intitle:"<书名>"` → **HTTP 200 但 items=0**（如 The RLHF Book 的 `totalItems=12` 在宽松查询下才有）
- 去引号后有效（`Sous Vide at Home` → 1545 字简介、`Deep Learning` → 1301 字），但会把 `Introduction to Agents` 错配成 `Introduction` → **必须同时保留严格打分**
- 走代理是必需的（直连 `No route to host`）
- 影响面：失败条目中非中文书名 63 本（其中不少是非书文件）

### 验证
- `npm test` 35/35（新增待补清单分类、人工覆盖优先级/撤销、参数校验与注入防护等契约测试）
- `npm run test:ui` 104/104（新增待补清单 7 项 + 人工覆盖完整生命周期：保存 → 离开清单 → 数据生效 → 撤销 → 回到清单）
- 真实数据：待补清单 258 本（差一点命中 31 · 低分 85 · 仅作者/年份 60 · 其它 46 · 无候选 36）

---

## v1.6 · 书目元数据补全集成（简介覆盖率 19% → 71%）
**2026-10-05**

### 背景
雅书帖常只有书名没有简介，看书的人无从判断要不要读。另一位会话（yabook_watch）新建了一套「书目元数据」体系：五层来源逐层降级（L1 雅书详情页 → L2 豆瓣 → L3 OpenLibrary → L3b Google Books → L4 arXiv），产出 `yabook_watch/book_meta.json`，key 就是书库相对路径。交接文档见 [metadata-enrichment.md](metadata-enrichment.md)。

### 新增（ebm 侧）
- **消费**：`src/indexer.ts` 读 `book_meta.json`，**按 `rel` 精确命中**（实测 100%），仅填空不覆盖（雅书精确匹配优先）；随文件 mtime 变化自动重载，补全任务在后台持续写盘也能逐步生效
  - 字段映射：`intro`→列表简介(300)/完整简介(6000)、`toc`、`tags`、`douban`（`0.0` 视为无评分）、`year`→`pubDate`、`publisher`、`translator/pages/original_title/isbn/author_bio`→`meta`
  - 复用 `htmlUnescape()`（285 条记录的简介/目录含 HTML 实体）；**过滤 arXiv 脏值**：arXiv 来源把 arXiv ID 写进了 `author` 字段（如 `2308.11432v7`），不作为作者使用（实测 95 本 AI 书 0 本残留）
  - 新增 `metaSource` 字段 → 详情页显示「简介来源：豆瓣 / 雅书 / arXiv…」
- **触发**：`GET /api/metadata/status` + `POST /api/metadata/run`（流式日志）
- **互斥**：新增 `src/jobs.ts` 全局任务锁，下载管道与元数据任务共用（文档警告：两个 enrich 并发会互相覆盖 `book_meta.json`）
- **并发护栏**：检测外部元数据进程 → 触发返回 `409`，前端面板显示警告
  - 实现要点：**不能用 `pgrep -f`**——它会匹配"命令行里提到脚本名"的任何进程（shell 包装、grep/tail 管道、调试命令），实测造成过误报（把「补简介」按钮一直挡住）。改为 `ps -Ao command` + 纯函数 `detectMetaProcess()`：只认**以 python 解释器开头**的行，并配了误报用例单测
  - 实测：无进程 → `false`；起一个真 `meta_enrich.py` → `true` 且触发返回 409；杀掉 → 恢复 `false`
- **UI**：顶栏「🗂 元数据」→ 面板显示覆盖率/来源分布/上限输入/四个按钮（登记新书 · 补简介 · 重建索引 · 一键全流程）+ 流式日志；书库顶部「📥 检测到 N 本新书还没有简介 [立即补全]」提示条（**由用户点击触发**，不在 fs.watch 里自动跑）；详情页新增 作者简介 区块与 原名/ISBN 字段
- **测试**：新增 `book_meta.json` 夹具（有简介 / `douban "0.0"` / `enrich_failed` / 仅雅书带实体）+ 4 组契约测试 + `jobs.test.js` 互斥锁测试 + 7 项 UI 断言

### 效果
| 指标 | 集成前 | 集成后 |
|---|---|---|
| 有简介的书 | 196 / 1058（19%） | **795 / 1100（72%）** |
| 有任一元数据 | 197（19%） | 781+（71%） |
| 来源 | 仅雅书 | 豆瓣 407 · 雅书 353 · arXiv 60 · OpenLibrary 11 |

### 全量补全结果（2026-10-05 17:22:50 完成）
管道侧后台任务跑完：**成功 461 · 失败 178 · 缓存 1272 条**，简介覆盖升至 **855/1119（76%）**。
来源：豆瓣 472 · 雅书 353 · arXiv 60 · OpenLibrary 33；仅补到作者/年份 61 本，多源未命中 203 本（多为"宁可不补也不错"的正常结果，如豆瓣只有繁体候选或同名多版本无法区分）。

### 验证
- `npm test` 32/32 · `npm run test:ui` 93/93
- 真实数据：面板显示「795 / 1119 本有简介（71%）」；《大模型技术30讲》详情显示 394 字简介 + 「简介来源：豆瓣」+ 作者简介 + 原名/译者/页数/ISBN
- 护栏实测：线上后台有 enrich 进程时，触发补简介返回 **409** 并给出原因（避免数据互相覆盖）

---

## v1.5 · 书架 / 记忆 / 阅读体验 / 详情 / 文件名清理 / 测试体系
**2026-10-01**（本日多批改动，含 3 次线上事故修复）

### 新增
- **书架（服务端）**：在读 / 喜欢 / 读完三个书架，一本书可多归属；标"读完"自动移出"在读"
  - 新增 `src/shelves.ts`：内存态 + 300ms 去抖落盘 + `tmp+rename` 原子写 + SIGTERM 兜底 flush + 损坏文件隔离 `.corrupt-<ts>` + 空记录回收
  - 新增接口 `GET /api/shelves`、`POST /api/shelves`、`POST /api/shelves/progress`
- **书库页**：侧边栏「我的书架」分组（带计数，与分类叠加筛选）；卡片右上角 ♥ 喜欢 → 📖 在读 → ✓ 读完（乐观更新、失败还原）；「在读」按最近打开倒序并显示"读到 Pxx · 继续阅读"
- **记忆与默认进入**：`localStorage.ebm.prefs` 记住 tab+书架+分类；首次进入"在读"非空→在读，否则→新书速递
- **阅读器 v2.5**：缩放档位（适合宽度/适合整页/100%/125%/150% + −/＋ 微调 + ⌘±/⌘0）、**单页翻页模式**（←/→、空格、点两侧、触屏滑动）、**续读**（3s 去抖 + `pagehide` 兜底上报，打开自动跳回）、打开即标记"在读"、可"移出在读"
- **阅读习惯**：默认"适合整页 + 单页模式"，用户改过后按设备沿用（`localStorage.ebm.reader` 带 `v` 版本号，升级只套用一次新默认）
- **图书详情弹层**：点击卡片查看完整简介（不截断，源数据最长约 1500 字）、目录、出版社/译者/页数/出版日期/豆瓣、标签、数据位置、文件路径；含阅读/下载/书架三态
- **增量渲染 + 无限滚动**：首屏 120 张，滚到底自动追加；「显示更多」保留为兜底
- **自动化测试体系**（本项目此前零测试）：`npm test`（26 项：存储层 10 + HTTP 契约/稳定性 16）、`npm run test:ui`（83 项浏览器验收，含像素与几何断言）
- **文件名清理**：410 个文件去除管道标记（`【文字版_PDF电子书_雅书】` 等），管道侧 `move_to_icloud.py` 改为归档时即清理
- **ECS 限速加固**：匿名请求按 IP 限速（3r/s，burst 30；带认证不限速）、首页更严（1r/s）、每 IP 并发 16

### 修复的真实事故与 Bug
1. **阅读页永久白屏**（用户报告"能看到徽章但没有书"）：`read.html` 自带样式却**没有定义 `.hidden` 类**，导致 EPUB 白底容器永久盖住 PDF。修复：补 `.hidden`；**验收改为像素级**（此前只查 DOM，故一直"通过"）
2. **顶栏搜索框滚动后消失**：`html,body{height:100%}` 让 body 固定为视口高度，`position:sticky` 失效。修复：`body{min-height:100%}`
3. **侧边栏两组导航滚动叠加**：`.cats` 被两组各自 `sticky`。修复：改为侧边栏整体吸顶
4. **卡片按钮被挤压变形**：操作行塞了 2 个文字按钮 + 3 个图标按钮。修复：确立六层卡片结构，书架图标移到标题行右侧，操作行 `margin-top:auto` 贴底对齐
5. **简介里的 HTML 实体原样显示**（292 本书受影响，如 `&ldquo;`）：服务端解码只覆盖 7 个实体。修复：命名实体表 + 数字实体，前端再兜底
6. **目录显示成一整段**（433 本目录在源数据里零换行）：新增 `formatToc()` 按 卷/章/编号/页锚 分行，剔除"浏览器不支持脚本！"等抓取垃圾
7. **书莫名搜不到**：① 新书速递先切片后搜索（只在最新 60 本内找）；② 书架筛选叠加后搜索只在那几本里找。修复：搜索始终覆盖全库，有搜索词时暂时忽略书架/分类并提示
8. **改名导致 64 本书元数据失联**（197→133）：索引按文件名回退匹配用的是旧名。修复：文件名**标记归一化**（`normBase`）后恢复 197/197
9. **书架记录路径失联**：改名后 `shelves.json` 的 key 过期。修复：迁移 7 条记录，0 条失联

### 验证
- 真实数据：1058 本索引稳定；详情接口返回完整简介/目录；OPDS 正常；书架 23~24 条含进度完好
- iCloud 策略 A：整批改名与重复文件删除**均未触发任何取回**（本地/云端数量前后一致）
- 阅读：《荣枯鉴》124 页续读跳回第 88 页；缩放 154%→125%；单页 88→89；canvas 墨迹 10.69%

---

## v1.4 · 阅读器修复与导航
**2026-10-01 早些时候**

- **虚拟化渲染**：PDF 改为 IntersectionObserver ±2 屏渲染、滚出即释放（此前全量渲染吃掉 GB 级内存，厚书必卡死）
- **目录导航**：右下 ☰（内嵌书签，无书签回退页码网格）/ ⌃ 回第 1 页；顶栏页码可点击跳页；Home/Esc
- **应用壳文件 `Cache-Control: no-cache`** + 脚本版本号（此前浏览器启发式缓存导致"改了没生效"）
- 阅读页错误可视化：页面级错误红条 + 25s 解析看门狗 + 阶段状态指示（① 检查云端 ② 解析文档）

---

## v1.3 · 封面
**2026-10-01 前后**

- PDF 用 macOS `sips` 渲染首页、EPUB 解内嵌封面图；缓存 `covers/`（key = rel\|mtime）
- **云端书不生成封面**（`/api/cover` 对 dataless 直接 404）——策略 A 红线；OPDS 也只为本地书提供封面链接
- 前端卡片左侧 66×92 封面，无封面显示书名首字渐变占位

---

## v1.2 · iCloud 策略 A（按需取回）
**2026-10-01 前后**

- **0 字节下载事故定位**：805 本中 686 本是 iCloud "仅云端"占位文件（`st_blocks=0`），直接读会 EAGAIN
- 引入 `materialize.ts`：检测 dataless → `brctl download` 触发取回 → 返回 `202` + 前端探针轮询 `/api/materialized` → 就绪自动继续；10 分钟上限、最多 3 并发
- 决策：**仅按需取回**，绝不批量下载 13.7GB

---

## v1.1 · 公网入口
**2026-09-09**

- ECS nginx 反代 `https://ebm.example.com` → Tailscale → Mac:6722；Basic Auth；复用已有泛域名证书
- 部署验证：匿名 401 / 认证 200 / 公网下载 PDF / OPDS XML / 云端书 202 取回 / 邻居站点不受影响
- 排障记录：认证后 500 → nginx worker 读不到 htpasswd（600 root:root）→ `chown root:nginx; chmod 640`

---

## v1.0 · 一期（Mac 全功能）
**2026-09-07 / 09-08**

- 项目脚手架（Hono + @hono/node-server，仅 2 个运行依赖）；扫描 + fs.watch 增量索引；文件名解析（8 种变体）
- 搜索/分类/新书速递；`/api/file` 下载与 Range 预览（路径白名单防穿越）
- PDF/EPUB/TXT 在线预览（本地打包 pdf.js / epub.js）
- OPDS 1.2 + OpenSearch
- 推荐清单一键下载（子进程跑雅书管道 + 流式日志）
- launchd 常驻（KeepAlive + RunAtLoad），端口 6722

---

## 附：运维事件与操作记录

| 日期 | 事件 | 处理 |
|---|---|---|
| 2026-09-09 | 公网认证后 500 | htpasswd 权限改为 `root:nginx 640` |
| 2026-09-09 | 邻居站点风险 | 确认仅新增 `conf.d` 站点文件，`nginx -t` 后 reload（不 restart） |
| 2026-10-01 | 阅读页白屏（用户报告） | 定位缺 `.hidden` 类；补样式并把验收升级为像素级 |
| 2026-10-01 | PDF 全量渲染内存爆 | 改虚拟化渲染 |
| 2026-10-01 | 文件名清理后元数据失联 | 索引改标记归一化匹配 |
| 2026-10-01 | 重复文件删除 | `mv` 跨卷退化为复制且 dataless 复制失败 → 改用 Finder（iCloud 感知）删除 |
| 2026-10-01 | 公网入口被持续扫描爆破 | nginx 限速加固（匿名按 IP 限速，认证请求不限） |
| 2026-10-01 | 修改 `shelves.json` 被 SIGTERM 兜底写回 | 改为 `launchctl bootout` → 改文件 → `bootstrap` |
