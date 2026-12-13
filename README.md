# 叽叽画室 · DrawGen

## 小手机联动

1.8.61 起支持[叽叽iPhone](https://github.com/fly6969321/jijiphone) 0.7.0 的独立选站。更新两个扩展并刷新酒馆，在小手机「设置 → 画室生图站」中选择微信照片和其他应用配图的生图站。手机任务直接使用画室生图，不额外调用提取，也不会更改正文的站点。

新接口 `window.jijiDrawgen.listSites()` 提供站点编号、名称、模型和是否为当前站点。`window.jijiDrawgen.draw(description, siteId)` 返回包含图片路径或内嵌图片的 `{ image }`，省略站点编号时跟随画室。指定的站点不存在时请求会终止。
