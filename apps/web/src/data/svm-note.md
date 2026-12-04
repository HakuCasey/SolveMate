**核心问题：** 能把两类样本分开的直线有很多，为什么要选择其中一条？SVM 寻找*间隔更大*的决策边界，并通过软间隔处理不完全可分的数据。

## 1. 用一张图理解间隔

![线性 SVM 示意图：实线为决策边界，虚线为间隔边界，黑圈标出支持向量](uploads/note-images/003574e535ca02573c5550152dcd32c6e0ca90fee6182ad345a903f20e1b2f53.png)

图中蓝色圆点与橙色三角形表示两类样本。实线是 $w^T x+b=0$，两条虚线是 $w^T x+b=\pm1$。黑圈内的样本落在间隔边界上，是这个线性可分示例的**支持向量**。

分类函数为 $f(x)=\operatorname{sign}(w^T x+b)$。两条间隔边界之间的距离是 $2/\|w\|$；在规范化约束下，最大化间隔等价于最小化 $\|w\|^2/2$。

> 支持向量机关注靠近边界、影响最优解的样本。软间隔下，支持向量也可能位于间隔内部，甚至被误分类。

## 2. 软间隔：允许违约，但付出代价

对样本 $(x_i,y_i)$，其中 $y_i\in\{-1,+1\}$，引入松弛变量 $\xi_i$：

$$
\begin{aligned}
\min_{w,b,\xi}\quad &\frac{1}{2}\|w\|^2+C\sum_{i=1}^{n}\xi_i\\
\text{s.t.}\quad &y_i(w^T x_i+b)\ge 1-\xi_i,\quad \xi_i\ge 0.
\end{aligned}
$$

消去松弛变量后，惩罚项对应 hinge loss：$\max(0,1-y_i(w^T x_i+b))$。

| 概念       | 数学含义             | 如何理解                    |
| ---------- | -------------------- | --------------------------- |
| 决策边界   | $w^T x+b=0$          | 分类结果在这里改变          |
| 安全间隔   | $y_i(w^T x_i+b)\ge1$ | 分类正确，且离边界足够远    |
| 间隔内样本 | $0<y_i(w^T x_i+b)<1$ | 分类正确，仍产生 hinge loss |
| 误分类样本 | $y_i(w^T x_i+b)<0$   | 落在边界的错误一侧          |

~~C 越大，泛化效果一定越好。~~ **C 越大，训练时对间隔违约的惩罚越强；泛化效果需要验证集判断。**

## 3. 核函数与参数

- **线性核**：$K(x,z)=x^Tz$，适合作为容易解释的基线。
- **RBF 核**：$K(x,z)=\exp(-\gamma\|x-z\|^2)$，可以形成非线性边界。
  - 较大的 $\gamma$ 让单个样本的影响更局部，边界可能更复杂。
  - 较小的 $\gamma$ 让影响范围更广，但不代表一定更合适。
- **特征尺度**会影响距离与正则化。标准化参数只在训练数据上拟合。

## 4. 一个可复用的分类实验

1. 先划分训练集和测试集，保留测试集用于最终评估。
2. 用 `Pipeline` 组合标准化与 `SVC`，避免交叉验证时泄漏统计信息。
3. 在训练集内比较 $C$ 与 $\gamma$，再查看独立测试结果。

```python
from sklearn.datasets import load_breast_cancer
from sklearn.model_selection import GridSearchCV, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

X, y = load_breast_cancer(return_X_y=True)
X_train, X_test, y_train, y_test = train_test_split(
    X, y, test_size=0.25, stratify=y, random_state=42
)
search = GridSearchCV(
    make_pipeline(StandardScaler(), SVC(kernel="rbf")),
    {"svc__C": [0.1, 1, 10], "svc__gamma": [0.001, 0.01, 0.1]},
    cv=5, scoring="balanced_accuracy"
)
search.fit(X_train, y_train)
print(search.best_params_)
print(search.score(X_test, y_test))
```

这是分类方法的教学示例，输出的是实际运行结果；没有预填准确率。

---

## 5. 自查与延伸

- [x] 区分决策边界和两条间隔边界。
- [x] 理解分类正确的样本也可能产生 hinge loss。
- [ ] 对比标准化前后的结果，并解释差异。
- [ ] 固定 C，比较不同 gamma 下的边界和验证分数。

**思考：** 一个远离边界的样本被轻微移动后，最优边界一定会改变吗？如果移动的是支持向量呢？

参考：[scikit-learn · Support Vector Machines](https://scikit-learn.org/stable/modules/svm.html)。示意图为原创绘制；本笔记可直接修改或删除。
