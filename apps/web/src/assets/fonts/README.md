# PDF 打印字体

`solvemate-print.woff2` 由 Google Fonts 的 Noto Sans SC 衍生，采用 SIL Open Font License 1.1，完整许可证见 [OFL.txt](OFL.txt)。字体名称为 SolveMate Print。

原文件：[NotoSansSC[wght].ttf](https://github.com/google/fonts/blob/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf)。SHA-256：`a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da`。

用途：离线导出中文笔记 PDF。原字体中部分汉字和部首共用字形，Chrome 导出的反向字符映射可能选择部首。构建脚本将重复映射拆成不同字形编号，保持原有形状和 Unicode 含义；不替换用户正文。常规字重为 400，粗体由打印引擎合成。

重建需要 Python 和 `fonttools[woff]`（本次使用 4.69.1），从仓库根目录执行：

```sh
python scripts/prepare-print-font.py /path/to/NotoSansSC.ttf apps/web/src/assets/fonts/solvemate-print.woff2
npm run licenses:generate
```

字体随网页打包并离线缓存，不在用户导出时下载。导出测试同时验证普通汉字、真实部首、常规与粗体的文字提取。
