# CADViewer architecture and self-hosting

## Overview

The unified viewer routes STL to a lightweight mesh parser and routes STEP/STP, IGES/IGS, and BREP/BRP through a local OpenCascade WebAssembly worker. Both the 2D and 3D renderers share the same file entry, recent-file UI, fit, zoom-window, background, and sidebar controls.

The 3D worker prepares display buffers and transfers them to the page. After meshing, large meshes are drawn as their buffers are uploaded in batches. For STEP, IGES and BREP files of 8 MiB or more, CADViewer starts with coarser display tessellation. A memory failure or timeout triggers one retry with a coarser mesh.

## WebCAD 3D runtime

Build the shared WebCAD runtime alongside the legacy static files to enable the WebCAD viewport, 14 material presets, display modes, lighting profiles, STEP/BREP refinement and spatial culling for dense STL meshes.

```text
node scripts/build-webcad-runtime.mjs <WebCAD checkout> <external build directory> [output directory] [WebCAD ref | --worktree | --release]
```

The build requires a WebCAD checkout with its installed dependencies and matched Replicad JavaScript/WASM pair. By default it builds from that checkout and records whether it used committed or local source. Use `--release` to rebuild from the pinned WebCAD release commit. Deploy the hashed bundles and their dependent assets before publishing `preview-runtime.json`, which records the WebCAD revision and selects the matching viewport and worker.

Maintain STL crease shading, cylinder normals and camera interaction in WebCAD's `src/mesh` and `src/viewport.js`. Both viewers use `MeshShape.describe` for STL previews and retain the displayed surface detail while the camera moves. The build also generates the two STL shading snapshots used by the source-only compatibility renderer. The default build refreshes them in `cad-viewer/`. With a separate output directory, copy the two files in the build directory's `standalone/` next to `model-geometry.js`. Keep the accompanying notices and source instructions. IGES uses the existing OCCT importer and renders its mesh in the shared viewport.

The runtime build also places a content-versioned, gzip-compressed copy of the OpenCascade WASM next to the worker. Serve the `*.wasm-gzip.bin` file as a static binary asset. The worker decompresses and compiles it as a stream. Keep `replicad_single.wasm` next to it for clients without streaming decompression and for recovery if the compressed asset is unavailable.

Set the customer defaults in the deployment's `viewer-config.js` under `window.CAD_VIEWER_CONFIG.webcadDisplay`. The supported keys are `finish`, `mode`, `quality`, `lighting` (WebCAD display preferences such as exposure and environment mode), and `materials` (the WebCAD version 1 material registry). Unspecified settings use the built-in defaults. The appearance panel presents three groups of finish swatches with labels and a soft-edge toggle.

CADViewer is a browser-only, read-only DWG/DXF viewer derived from [mlightcad/cad-viewer](https://github.com/mlightcad/cad-viewer). It focuses on opening large drawings quickly with progressive rendering and reduced main-thread memory pressure.

- Local files are parsed in the browser by a Web Worker and LibreDWG WebAssembly.
- The worker emits lightweight batches instead of building a complete JavaScript CAD database.
- Canvas 2D renders outlines first, then curves, dimensions, text, hatches, and block references.
- Fonts are loaded after geometry and only when the drawing requires them.
- The viewer supports local files, same-origin `?file=` URLs, recent-file history, pan, zoom, fit-to-view, zoom window, and background switching.

## 3D metal surface-finish preview / 三维金属表面效果预览

For supported 3D models, the right-side finish switch applies a WebGL visual treatment to the dominant exported colour group, normally the base component. It offers Light Gold, Nickel, 24K Gold, Gunmetal, four lower-gloss matte variants, Antique Brass and Antique Silver. Antique finishes use the bundled reference texture through seamless object-space triplanar projection, so the aged marks remain on the model while it rotates. Other exported component colours are preserved.

对于支持的三维模型，右侧表面效果切换会向面积最大的已导出颜色组（通常是主要基材）应用 WebGL 视觉效果。可选择浅金、镍、24K 金、枪色、4 种低光泽哑光效果、仿古黄铜和仿古银。仿古效果使用仓库内置参考纹理，并以无缝物体坐标三向投射，因此模型旋转时旧化痕迹会固定在表面；其他已导出的配件颜色保持不变。

This feature is for visual communication only. It does not replace an approved physical sample, a plating/PVD specification, colour tolerances, coating thickness or production acceptance criteria.

For supported long, axis-aligned extruded faces, a guarded display-normal correction uses repeated cross-sections and local curve fitting to reduce reflection ripples. Other faces retain their imported normals; vertices and source CAD files remain unchanged.

Metal rendering retains CAD face adjacency to add subtle, subpixel boundaries at open edges, creases above 20 degrees and imported colour transitions. Internal tessellation diagonals and tangent fillet seams remain hidden. The boundary is depth-tested inside the surface shader, so it does not expose hidden edges or draw a black wireframe. Appearance > Soft edges can hide these boundaries independently of recess shading; `ModelViewer3D.setSurfaceEdges(boolean)` uses the same operation. Devices without standard WebGL derivatives retain the normal metal shading.

金属显示保留 CAD 面邻接信息，在开口、超过 20 度的折角和导入颜色交界处添加低对比细边界。三角剖分内部线和相切圆角接缝保持隐藏；边界在表面着色器中参与深度测试，不显示遮挡边。缺少标准 WebGL 导数扩展的设备继续使用原有金属着色。

Metal recesses use a packed linear-depth prepass and sixteen nearby screen-space samples (eight directions, two rings). Only geometry above the current surface plane contributes to occlusion. A finite distance falloff and rejected background samples avoid drawing a halo around silhouettes. The profile is shared with WebCAD: model-radius ratio 0.035, angular bias 0.06, strength 1.5, minimum visibility 0.42. Occlusion affects the metal lighting before tone mapping and works with boundaries hidden; it neither changes CAD geometry nor paints a guessed colour onto logo faces. Sampling is limited to a 32-pixel radius. Off-screen and hidden geometry cannot contribute, so this is a real-time approximation rather than ray-traced lighting. Devices without high-precision fragment shaders or a complete render target keep the existing material shading.

金属凹槽采用真实网格深度的局部遮蔽，让凹字底部与邻近槽壁获得适度暗部。外观面板的“柔和边线”可以独立关闭，凹槽明暗继续保留。此效果不会修改 LOGO、几何、法线或源文件；屏幕外及被完全遮挡的表面不参与计算，不等同于完整光线追踪。

The page API `window.cadViewer.setSurfaceEdges(false)` calls the same persisted operation as the checkbox. Its argument must be a boolean or it throws `TypeError`; the result reports `surfaceEdges` and depth-occlusion availability. `window.cadViewer.getState()` also reports `surfaceEdges` and `recessShading` so agents can read back the active display state. No model revision, file bytes or export changes are involved.

对于符合条件的轴向长拉伸面，查看器通过重复截面和局部曲线拟合修正显示法线，减少反光波纹。其他面保留导入法线，不改变顶点或原始 CAD 文件。

The default product studio uses camera-space side softboxes, a rear rim and a dark flag. Its analytic radiance and split-sum metallic BRDF are shared with WebCAD, so it does not download the old HDR for default rendering. The retained HDR decoder supports legacy source compatibility. Roughness controls explicit interpolation between guttered atlas levels, without screen-derivative LOD or texture-LOD extensions. Longitude gutters wrap continuously; texture uploads explicitly reset vertical-flip state. Imported CAD normals are retained rather than re-averaged from tessellation. Antique finishes combine the supplied texture with spatially varied polished reflections. No external rendering service or CAD geometry edits are involved; ground contact shadows and path-traced self-reflections are not implemented.

默认产品摄影棚采用相机侧上方长条柔光箱、背侧轮廓光和下方暗反射区；与 WebCAD 共用同一反射和金属 BRDF 规则，默认不下载旧 HDR。粗糙度控制带边缘保护像素的图集层级插值，不依赖屏幕导数或纹理层级扩展；经度接缝连续，上传纹理时明确还原垂直翻转状态。保留 CAD 导入法线，不再按三角网格重新平均。仿古效果结合参考纹理与局部磨亮反射。不调用外部渲染服务，不改 CAD 几何；目前未实现地面接触阴影或路径追踪自身反射。

此功能仅用于视觉沟通，不能替代批准实体样、电镀或 PVD 规格、颜色公差、镀层厚度或量产验收标准。

## Interaction lock and UI language / 交互锁定与界面语言

The workspace has one file entry and a context-sensitive toolbar: 2D pan and 3D orbit share the same location; standard 3D views and the grouped finish inspector appear only for models. Recent-file search distinguishes server files, local files available in the current session, and local entries requiring re-selection after refresh. Local file bytes stay in memory and are never persisted by the history UI.

Opening a new file aborts the previous download and invalidates its parser generation. Cancellation stops both download and parser workers. Failed downloads restore access to an already complete view; parser failures offer inline retry or a new file selection. Partial drawings never unlock view controls. Keyboard shortcuts and the command palette invoke the same handlers as the visible tools.

文件入口、上下文工具栏、最近文件搜索、命令搜索及错误恢复共用同一套操作。二维显示平移；三维显示旋转、标准视角与分组外观面板。加载可取消，切换文件会停止旧下载及解析，过期结果不能覆盖新文件。本机文件只在当前会话保留文件引用，刷新后明确提示重新选择。背景、外观、侧栏宽度保存为带版本的本机偏好。

While the drawing is loading, the viewer does not bind pan, wheel-zoom, or zoom-window actions. A drag or wheel attempt only shows a wait cursor and a transient “Loading... please wait” hint near the pointer; it cannot change the camera. The actions are bound after all geometry, block references, and text/font work finish. A completed fast interaction reports its refinement-render duration in the status bar.

The standalone viewer has a small built-in Chinese/English message catalog. Set `language` to `'zh-CN'` or `'en'` in `cad-viewer/viewer-config.js`; use the same setting in `viewer-config.local.js` for an offline or private deployment. The language is deliberately deployment-configured rather than selected through the UI.

图纸载入期间，查看器不会绑定平移、滚轮缩放或框选放大动作。用户尝试拖动或缩放时，只会看到等待光标以及指针附近短暂淡出的“载入中...请稍后”提示，视图不会改变。所有图元、块引用与文字/字体处理完成后才绑定这些动作；快速交互结束后，状态栏显示本次精绘耗时。

独立查看器内置中英文文案。请在 `cad-viewer/viewer-config.js` 中将 `language` 设置为 `'zh-CN'` 或 `'en'`；离线或私有部署时，在 `viewer-config.local.js` 使用相同设置。语言由部署配置控制，界面不提供切换器。

The project intentionally omits the upstream editing, selection, and plugin systems. Proxy objects, external images, and uncommon custom entities may not render.

## Public and offline font configuration

`cad-viewer/viewer-config.js` is the public configuration. Local development uses the repository's relative `cad-data` directory, while public hosts use the configured public CDN. Its `language` field selects `'zh-CN'` or `'en'` for the UI.

For an offline or private-network deployment, copy `cad-viewer/viewer-config.local.js` to `viewer-config.js` in the deployment copy. This keeps font requests on the same server and avoids a public-network dependency.

Configuration priority is:

1. URL query parameter `?data=<encoded URL>`.
2. `window.CAD_VIEWER_CONFIG.dataBaseUrl` defined before `viewer-config.js` loads.
3. The environment default in `viewer-config.js`.

The DATA endpoint must provide `fonts/fonts.json` and the font files referenced by that manifest. Cross-origin endpoints must enable CORS.

## Generic deployment checklist

1. Copy the runtime files under `cad-viewer/` to a static web server.
2. Use the local configuration template for offline/private deployments.
3. Configure the server to return `.wasm` as `application/wasm`.
4. Verify that the page, worker, JavaScript bindings, and WASM return HTTP 200.
5. Open a representative DWG and verify geometry, text, toolbar, pan, and zoom.
6. Do not publish business drawings, browser history, logs, backups, or fonts without redistribution permission.

Deployment credentials, hostnames, internal paths, and organization-specific procedures do not belong in this public repository.

## Repository relationships

- Fork: [Orua/CADViewer](https://github.com/Orua/CADViewer)
- Upstream viewer: [mlightcad/cad-viewer](https://github.com/mlightcad/cad-viewer)
- WebAssembly bindings: [mlightcad/libredwg-web](https://github.com/mlightcad/libredwg-web)
- DWG parser: [LibreDWG/libredwg](https://github.com/LibreDWG/libredwg)

The public `main` branch contains this Golden Luck progressive viewer and is tagged for each deployed release. Upstream changes should be reviewed and selectively integrated instead of blindly overwriting the public implementation.

## Licensing

This is a mixed-license repository. See [`LICENSE.md`](LICENSE.md) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) before redistributing it.
