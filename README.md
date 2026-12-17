# DDUserScript

个人油猴脚本合集。

## 脚本列表

### 1. 1000qm 屏蔽助手

- **文件**：[1000qm-blocker.user.js](./1000qm-blocker.user.js)
- **站点**：[阡陌居](https://www.1000qm.vip/)
- **最新版本**：1.4.3
- **Greasy Fork**：https://greasyfork.org/zh-CN/scripts/595692

#### 功能

**自动签到（v1.4 新增）**
- 打开首页自动完成每日签到
- 随机选 9 个表情之一（开心/难过/郁闷/无聊/怒/擦汗/奋斗/慵懒/衰）
- 按 24 小时时段发送不同签到文字
- 自动领每日威望红包（+1 威望）
- 当天只签一次，不重复
- 悬浮按钮右上角显示签到状态灯：🟢 已签到 / 🟠 进行中 / 🔴 失败

**板块屏蔽**
- 按分类屏蔽：勾选不想看的分类（如历史架空、女频），对应帖子立即隐藏
- 按作者拉黑：点作者名旁的 🚫 按钮，或在面板中点作者名
- 屏蔽设置本地持久化，跨版块共享
- 每个版块自动适配自己的分类体系
- 主页/帖子详情页自动静默

---

### 2. 同人小说网(trxs.cc) 全本TXT下载器

- **文件**：[trxs-downloader.user.js](./trxs-downloader.user.js)
- **站点**：[同人小说网](https://www.trxs.cc/)
- **最新版本**：2.4
- **Greasy Fork**：https://greasyfork.org/zh-CN/scripts/595690

在 trxs.cc 任一同人小说目录页，一键抓取全本并导出标准听书 TXT：

- **GBK 解码**：解决老站 GBK 编码乱码
- **3 并发抓取**：比串行快 3 倍，每章间隔 150ms 防封
- **IndexedDB 断点续传**：中途刷新/断网后重新打开可继续
- **听书 TXT 格式**：章节标题独占一行、无分隔线、自动去掉书名前缀和作品简介，多多朗读等 App 导入后自动分章
- **节→章统一**：网站用"第X节"，导出统一为"第X章"
- **广告过滤**：自动剔除宣传语、广告链接
- **链接兼容**：同时支持 `/tongren/{id}/xxx.html` 与 `/view/2-{id}-1.html` 两种章节链接

---

### 3. B站空间IP属地显示

- **文件**：[bili-space-ip.user.js](./bili-space-ip.user.js)
- **站点**：[哔哩哔哩](https://space.bilibili.com/)
- **最新版本**：1.2
- **Greasy Fork**：https://greasyfork.org/zh-CN/scripts/603975

在 B 站用户空间页把该用户的 IP 属地贴在用户名后面显示，不用再点进动态翻找。

- **PC / 移动端通用**：`space.bilibili.com` 与 `m.bilibili.com/space`
- **徽章贴在昵称后**：不遮挡头像与页面布局；名字元素晚于脚本渲染时会自动迁移到位
- **一次扫码登录**：手机 B 站 App 扫码拿到 access_key，长期有效、到期自动续期
- **手动兜底**：支持直接粘贴 access_key
- **状态明确**：未登录 / 获取中 / 已获取 / 失败都有提示
- **原理**：TV 端登录接口取凭证 → App 端 `Dynamic/DynSpace` 取最近动态 ID → `Dynamic/DynDetail` 读取动态详情中的 IP 属地字段

#### 使用

1. 打开任意 B 站用户空间页
2. 点右下角圆形「IP」按钮
3. 点「扫码登录」，手机 B 站 App 扫一扫并确认
4. 徽章自动显示该用户 IP 属地

登录凭证只存本机 Tampermonkey 存储（GM_setValue），不上传第三方；面板里「退出登录」可随时清除。

### 4. 拷贝漫画阅读进度记忆

- **文件**：[copy-manga-progress.user.js](./copy-manga-progress.user.js)
- **站点**：拷贝漫画（copymanga / mangacopy / 2026copy / copy20 等镜像）
- **最新版本**：1.4.2
- **Greasy Fork**：https://greasyfork.org/zh-CN/scripts/608498
- **Release**：https://github.com/caimttth3-eng/DDUserScript/releases/tag/copy-manga-progress-v1.4.2

记住每部漫画上次看到第几话：阅读页自动记录，目录页书名旁边直接显示「上次看到 XXX」的圆角小标签，点一下就能跳回去。

- **阅读即记录**：进章节页自动写入 slug → 章节 id / 完整章节名 / 话数
- **只增不减**：正文之间只保留话数更大的记录，误点第一话不会把进度倒退；番外（无话数）按最近访问记录，可被正文覆盖
- **目录页角标**：书名标题旁显示上次看到的章节名，左键直达、右键开菜单；没有记录时显示 ⚙ 并左键打开菜单
- **域名白名单**：菜单「添加域名」把域名存进本地白名单，配套「匹配规则说明」讲清白名单与 @match 的区别
- **整站备份**：导出 / 导入 JSON，合并同样走只增不减
- **线上同步**：菜单里从站点浏览记录接口分页拉取历史再合并
- **PC + H5**：`/comic/<slug>/chapter/<id>` 与 `/h5/comicContent/<slug>/<id>` 两套路径都支持

![详情页：书名旁的进度按钮（未记录时显示 ⚙）](./images/copy-manga-detail.png)

![已读过的书：书名旁直接显示上次看到的章节](./images/copy-manga-badge.png)

![右键打开的进度菜单：继续阅读 / 添加域名 / 备份导入 / 线上同步](./images/copy-manga-menu.png)

---

### 5. 🔒 YouTube 字幕锁 + 评论译

- **文件**：[yt-caption-lock.user.js](./yt-caption-lock.user.js)
- **站点**：YouTube（www.youtube.com / m.youtube.com）、TikTok（www.tiktok.com）
- **最新版本**：2.5.8
- **Greasy Fork**：https://greasyfork.org/zh-CN/scripts/609809
- **Release**：https://github.com/caimttth3-eng/DDUserScript/releases/tag/yt-caption-lock-v2.5.8
- 字幕：劫持 `/api/timedtext` 注入 `tlang`，换集自动续翻，不用点 CC
- 评论：自动展开长评论再翻译，译文独立成块、原文变灰，本地缓存 2000 条，中文跳过
- Shorts：字幕钉在画面底部 14%，按住上下拖动并记住位置
- Shorts 16:9：横屏内容点「16:9」后按可用区（扣掉左侧导航和右侧评论区）铺开，底部滑条手动调 0.6–2.6 倍，1× 正好铺满宽度，滑到下一条自动还原
- TikTok：同一套评论翻译，文本取 comment-level-1，桌面端点开右侧评论图标后生效
- 锁定：刷下一个视频时右侧面板钉在「评论」，不跳「猜你喜欢」，菜单里可开关
- 面板：右下角悬浮按钮切换 9 种语言，或一键关闭评论翻译

### 6. X 图片查看器（B站评论区式）

- **文件**：[x-image-viewer.user.js](./x-image-viewer.user.js)
- **站点**：[X / Twitter](https://x.com/)
- **最新版本**：5.5.3
- **Release**：https://github.com/caimttth3-eng/DDUserScript/releases/tag/x-image-viewer-v5.5.3

在 X 上按 B 站评论区的看图习惯查看推文图片：

- **点开先适应屏幕**：自动缩放到刚好放进视口，不裁切
- **点图切换**：点一下 100% 原尺寸，再点回适应屏幕
- **放大后拖动**：放大状态下按住图片鼠标拖动平移
- **滚轮缩放**：以鼠标位置为中心缩放，10%–800%
- **← → 切图**：多图推文按键切换，界面左右按钮也能点
- **关闭**：点空白处或按 Esc
- **多图增强**：支持背景图渲染的查看器；X 自身切不动时按本地图片顺序兜底；混合媒体推文翻到视频自动交回 X 播放器
- **不误伤浮层**：举报、菜单等小弹窗里的点击不会触发图层
- **适配新版查看器**：X 新版全屏 dialog 版式可正常识别

---
---
## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（或 Violentmonkey）
2. 打开对应 .user.js 文件，点 Raw，Tampermonkey 会提示安装
3. 或直接点 Greasy Fork 安装链接

## License

MIT
