# 龙游世界

[进入三维游览](https://evelynnn0378.github.io/longyou-world/)

电脑上点一下画面即可用鼠标或触控板滑动转向，按 Esc 返回面板。方向键或 WASD 移动，飞行时用 Q / E 升降。滚轮和双指捏合都可缩放。手机横转后可使用屏幕方向键和触摸转向。

龙游会馆、风息公园、水下会馆和龙游城市可从顶部进入。风息公园支持四季和观光电梯，龙游城市的落地窗位于同一片公园模型内。「面板」提供设定图、相机机位及画面设置。

## 资源

程序首次只加载当前场景。会馆三维网格约 0.81 MB，公园网格约 1.87 MB，冬季雾凇约 0.56 MB，水下会馆约 0.41 MB。图片按需加载。浏览器允许缓存时，访问过的场景可在断网后再次游览。

上线版采用轻量网格与 WebP 设定图。完整可编辑数模和原尺寸图册保存在制作目录。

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
node scripts/check_site.mjs docs "$longyou_build"
```

GitHub Pages 从 `main` 的 `docs/` 发布。[GitHub Pages 发布说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

场景取材于《罗小黑战记》。部分乔木采用 Poly Haven 的 CC0 树模，网页使用 SIL OFL 授权字体。构建时使用 MIT 授权的 meshoptimizer v0.25。[树木来源](https://polyhaven.com/a/island_tree_01) · [字体许可](docs/assets/font/OFL.txt) · [简化库许可](scripts/vendor/meshoptimizer/LICENSE.md)
