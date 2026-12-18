# 龙游世界

[进入三维游览](https://evelynnn0378.github.io/longyou-world/?v=8)

电脑上点一下画面即可用鼠标或触控板滑动转向，按 Esc 返回面板。方向键或 WASD 移动，飞行时用 Q / E 升降。滚轮和双指捏合都可缩放。手机横转后可使用屏幕方向键和触摸转向。

龙游会馆、风息公园、水下会馆和龙游城市可从顶部进入。风息公园支持四季和观光电梯，龙游城市的落地窗位于同一片公园模型内。「面板」提供设定图、相机机位及画面设置。

龙游会馆的码头可上船、踏水或游泳。船上用 W、S 划桨，A、D 转舵，游泳时用 Q 下潜、E 上浮。水下会馆南侧的玻璃潮闸通向接引厅，从二层书阁向东可进入潮声演武场。面板的「场景调试 → 步行起点」可定位码头、阶下廊、北汀双桥、誊录半层和赛场。

会馆可从朱亭、莲盘折阶登上主台，西阶通往单檐亭，东桥通往双檐亭。风息公园和龙游城市共用城南街区。在「面板 → 场景调试 → 步行起点」选择城南商业街、百货前广场、过街天桥、伤心楼顶、工地参观廊或双塔机下。两台塔机在线展示停机姿态，回转、小车和卷扬控制保存在 Blender 制作工程内。

## 资源

首次打开时可以选择「轻量进入」或「下载原精度包」，之后可在顶栏「画质」切换。浏览器会记住选择。

- 轻量版按场景下载精简的网格。会馆约 1.37 MB，公园约 1.96 MB，冬季雾凇约 0.59 MB，水下会馆约 0.45 MB。
- 原精度包约 167 MB，包含原始网页模型的完整三角面、原尺寸树木与建筑立面贴图、1024 × 1024 材质纹理及冬季雾凇。当前场景优先加载，其余场景随后下载到浏览器缓存。切回轻量会停止剩余的原精度下载。

设定图按需加载。浏览器允许缓存时，已下载的场景可以断网重访。完整可编辑数模和原尺寸图册保存在制作目录。

## 轻量资源镜像

轻量版的网页脚本、网格、贴图和缩略图通过 jsDelivr Gcore 加载。镜像读取公开的 [资源仓库](https://github.com/Evelynnn0378/longyou-world-web-assets)。请求异常时会改用 GitHub Pages 上的原地址。原精度分包通过现有下载流程获取。

更新轻量资源时，将对应文件按相同路径同步到资源仓库，再更新 `docs/sw.js` 的镜像提交号、缓存版本以及网页资源版本。

## 从制作目录更新

在仓库根目录运行以下命令。Python 需安装 NumPy 和 Pillow。Blender 与路径可按本机安装位置调整。

```sh
project="/Users/moonshot/Documents/龙游GPT"
longyou_build="$(mktemp -d)"
clang++ -O3 -std=c++17 -shared -I scripts/vendor/meshoptimizer \
  scripts/simplify.cpp scripts/vendor/meshoptimizer/*.cpp -o "$longyou_build/simplify.dylib"
/Applications/Blender.app/Contents/MacOS/Blender --factory-startup --disable-autoexec -b \
  "$project/三维数模/龙游会馆与风息公园.blend" --python-exit-code 8 \
  --python scripts/collect_canopies.py -- "$longyou_build/canopies.npz"
python3 scripts/pack_worlds.py "$project" docs --simplifier "$longyou_build/simplify.dylib" \
  --canopies "$longyou_build/canopies.npz"
python3 scripts/pack_original.py "$project" docs
node scripts/verify_routes.mjs docs/assets/scene-data.js
node scripts/check_site.mjs docs "$longyou_build" desktop
node scripts/check_site.mjs docs "$longyou_build" original
```

GitHub Pages 从 `main` 的 `docs/` 发布。[GitHub Pages 发布说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

场景取材于《罗小黑战记》。部分乔木采用 Poly Haven 的 CC0 树模，网页使用 SIL OFL 授权字体。构建时使用 MIT 授权的 meshoptimizer v0.25。[树木来源](https://polyhaven.com/a/island_tree_01) · [字体许可](docs/assets/font/OFL.txt) · [简化库许可](scripts/vendor/meshoptimizer/LICENSE.md)
