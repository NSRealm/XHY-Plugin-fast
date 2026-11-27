# W4 SVG 分机制取证

> 当前进展：2026-10-27 W4工具及指定验收已收口；本文保留当时实现/失败记录。新增能力、最新线上证据和未通过项见[W4收口验收](协会官网W4收口验收.md)。

更新：2026-10-26。`site-cli.cjs page-audit` 新增可选 `pages[].svg`，明确区分内联静态 SVG、CSS 驱动 SVG、SMIL 自带动画、外部 SVG 图片。报告不将一种机制的结果推广到其他机制，也不将显示结果当作上传成功或美观度验收。

## 输入与执行

入口、目标快照及请求限制沿用[页面取证](协会官网W4页面取证与验证.md)。不加载后台凭证，不上传，不点击或触发 SVG 动画开始事件。对明确的公开页面添加：

```json
{
  "svg": [
    {"key": "logo", "selector": "svg#actual-logo", "mode": "inline-static"},
    {"key": "css", "selector": "svg#actual-css-art", "mode": "css-animation", "timesMs": [0, 250, 750]},
    {"key": "smil", "selector": "svg#actual-smil-art", "mode": "smil", "timesMs": [0, 300, 900]},
    {"key": "image", "selector": "img#actual-svg-image", "mode": "image"}
  ]
}
```

```powershell
node site-cli.cjs page-audit --input 页面矩阵.json --snapshot 完整盘点.json --out-dir outputs/新证据目录
```

每页最多4个目标，key 唯一；每个 selector 必须匹配一个目标。前三种 mode 要求真正的 SVG 命名空间根 `<svg>`；image 要求 `<img>`，不支持 object、embed、iframe、CSS背景或仅凭扩展名判断。

states 默认 `["default","reduced-motion"]`，可选其中一项；每个状态采用独立上下文，减少动态效果模式在导航前设置。需要 hover/focus 时另用[动态取证](协会官网W4动态取证与验证.md)，本入口不模拟触发事件。

timesMs 为2至6个递增整数，首项0、最大60000毫秒；与motion及轮播按状态/视口累计最多180000毫秒，见[长周期说明](协会官网W4长周期动效与养蜂案例.md)。静态和图片默认 `[0,150]`；CSS/SMIL默认 `[0,250,750]`。应根据真实动画周期调整采样；未采到变化不证明整个动画周期都静止。目标与后代默认最多200个节点，maxElements最大500；预算不足为 partial。SVG状态计入总共36个上下文的页面矩阵预算。

## 分机制证据

报告沿用 v2，以 svgKey/state/width 区分状态行，row.svg.frames 保存逐帧 SVG 观察与局部 PNG 摘要。采样复用 motion 工具的实际时间记录、固定目标区域与缩放页面保护；整体缩放旧站的局部截图仍明确标为未适配，不冒充响应式验收。

- 内联静态：记录 viewBox、节点矩形、计算 fill/stroke/opacity/transform、数值 animVal、屏幕变换矩阵及引用。声明了动画的“静态”目标会有独立提示。
- CSS 驱动：识别目标及后代的实际 CSSAnimation 对象，记录名称、状态和时间。属性及截图变化分别记录；未观察到 CSS 动画对象不等于 SVG 机制全部不可用。
- SMIL：分别记录 animate、animateTransform、animateMotion、set 的声明、起始时间、时长与目标节点，结合数值/矩阵/绘制样式取样。SVG时钟推进不能单独证明动画已运行；begin=indefinite 不会被工具主动启动。未开始及未采到变化分别提示。
- 外部图片：记录实际 currentSrc、解码状态和固有尺寸，结合此次浏览器已经取得的图片响应字节、HTTP状态、MIME和SHA-256验证。对响应文本使用脱离主页面的 XML DOM 解析，核对 SVG 根节点和命名空间，不注入或执行其中脚本。不按 .svg 后缀、MIME或HTTP 200单独认定是SVG。

外部图片内部 CSS/SMIL 不通过 `<img>` 的主页面 DOM 猜测。即使图片区域发生变化，也只记录像素变化；机制归因保持 not-isolated。reduced-motion 下仍有变化会提示 `SVG_REDUCED_MOTION_CHANGED`，不据此单独判为无障碍违规。

## ID 与引用

每帧检查目标内 ID 在主文档的重复情况，以及 href/xlink:href、计算 fill/stroke/filter/clip-path/mask/marker 中可解析的 url 引用。缺失、歧义、指向目标之外分别记录；跨模块引用不直接视为损坏。外部引用仅记录，不跟随额外请求。

主文档最多核对5000个带ID节点，每帧最多保留200条引用，字符串最多500字符；超限明确 partial。并非完整 CSS 语法分析器，不证明所有复杂引用、Shadow DOM或iframe均正确，不执行自动重命名。

## 外部图片证据边界

图片证据来自原有请求拦截器，不额外下载或绕过重定向/保护路径。每个图片状态最多保留16个不同图片响应，响应需有有效 Content-Length 且不超过2MiB；取得正文后再次检查实际大小。长度缺失、正文无法读取、预算不足或未观察到目标响应均为 partial。响应正文只用于解析并计算摘要，不写入报告。

同一URL出现不同响应字节或状态时，保留有限摘要历史并标记 `SVG_IMAGE_RESPONSE_CHANGED`，不覆盖后宣称它就是目标原始图片。currentSrc取样期间变化同样标为 partial。data/blob URL目前不做来源核验。URL片段单独保留在currentSrc中，使用去掉片段的请求地址关联响应；验证整个SVG来源不等于验证片段裁切正确。

每个结果明确 `uploadVerification: not-performed`，历史SVG上传被拒绝的记录不因本工具显示正常而解除。重新上传或部署需要独立上传链路和结果回查。

## 验证范围

本轮仅使用本地合成页面及系统 Edge。覆盖静态SVG、CSS动画与减少动态效果、SMIL数值变化和未开始的声明、重复ID/缺失/跨模块引用、外部SVG字节与解码核验、PNG改名SVG、404、无长度正文、重定向不重放、重复URL响应变化及目标类型/预算错误。完整视觉验收仍需结合截图；observed仅表示完成指定取样，不代表findings为空或效果通过。

首批SVG取证不等于W4收口。真实站点SVG效果、SVG上传兼容范围、轮播交互与业务去重、真实链接落地闭环和全站视觉验收仍待完成；首批[明确链接取证](协会官网W4链接落地验证.md)已离线实现；W5—W7尚未交付。

## 本轮完成记录

目录版本0.5.15。最终完整回归473项全部通过，0失败、0跳过；包含11项SVG相关测试及既有页面、动态、样式依赖、分发和CLI兼容回归。20项契约、4项能力校验通过，405文件/9域登记通过；两套分发白名单和默认测试入口已同步。没有执行生产SVG上传、真实站点改写或正式发布包构建。

全量日志为 `outputs/site-tool-w4-svg-20261026/full-tests.txt`，结果与关键源码摘要见同目录 `validation-summary.json`。目录版本字段的3条CLI兼容基线已明确同步0.5.15，其余既有输出和退出行为保持原检查要求。
