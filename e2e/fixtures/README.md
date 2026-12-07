# 测试样本

这些文件是人工构造的非个人数据，供 `e2e/` 端到端测试（如 `subjects-materials.spec.ts`、`reading.spec.ts`、`robots.spec.ts`、`settings-backup-data.spec.ts`）和人工验收使用。损坏文件和空文件是有意保留的输入，不要通过修复样本让异常用例失效。

| 文件                                                                    | 用途                             |
| ----------------------------------------------------------------------- | -------------------------------- |
| `pages-5.pdf`                                                           | 五页可检索文字，页码、查找与引用 |
| `lesson.pptx`                                                           | 三页课件，验证 LibreOffice 转换  |
| `corrupt.pdf`、`empty.pdf`、`fake.pptx`、`not-material.txt`             | 损坏、空、伪装及不支持格式       |
| `robot-valid.json`                                                      | 配置导入及重名处理               |
| `robot-invalid.json`、`robot-foreign.json`                              | JSON 语法和外来格式              |
| `robot-future-version.json`、`robot-incomplete.json`                    | 不支持的版本、空白必填指令       |
| `backup-invalid.zip`、`backup-foreign.zip`、`backup-future-version.zip` | 损坏、外来及不支持的备份         |

从仓库根目录执行 `python3 e2e/fixtures/generate.py` 可重新生成标准库样本。生成 PPTX 需要 `python-pptx`；复用已有虚拟环境安装并执行即可。脚本缺少该依赖时明确跳过 PPTX，不删除已提交样本。大于限制的文件在测试内存中生成，不提交到仓库。

更改样本格式时，同时修改生成脚本、对应断言和 `docs/testing/test-cases.md`。版本号要跟随导入格式规则，不能把有意无效样本改成有效输入。ZIP/PPTX 包含打包时间，不以二进制完全相同作为生成验收标准。
