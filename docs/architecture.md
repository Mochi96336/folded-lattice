# Folded Lattice 架構

Folded Lattice 將「共享的晶格模擬」與「作品的個性」分開。`core` 提供可重用的資料結構、拓撲建構、模擬系統與引擎生命週期；`presets` 決定一個作品要組合哪些模組、如何建立設定、如何顯示，以及如何接收平台設定。

## 依賴方向

```text
app → preset registry → presets/features → core
core 不得 import：
- `features`
- `wallpaper`
- `presets`
- `app`
platform adapter → property bindings
```

其中：

- `src/app/main.ts` 只處理瀏覽器入口接線：DOM 查找、URL 訂閱、resize debounce、visibility、debug handles 與 unload cleanup。
- `src/app/presetRuntimeManager.ts` 管理 preset runtime：解析 preset/mode、staging、renderer/engine 建立、pointer/Lively/WebGL recovery 綁定、原子 commit/rollback 與 dispose。
- `src/presets/registry.ts` 是 preset 的唯一解析入口。URL 或平台事件只需要提供名稱，registry 便回傳完整的 `PresetDefinition`。
- `src/presets/` 組合共享 core 系統與作品專屬 feature。preset 不把作品名稱或 id 傳進 core 讓 core 分支處理。
- `src/features/` 放置某個可重用 feature 的設定、runtime resource 與型別；它可以依賴 core contract，但不應把另一個作品的知識塞回 core。
- `src/core/` 不依賴具體作品。core 只認識通用的 `FoldedLatticeConfig`、`SimulationState`、system、topology builder 與 renderer contract。
- `src/wallpaper/` 是平台 adapter。它把 Lively 的 property 事件轉成 preset 提供的 binding，不直接讀寫 feature config。

## 主要責任

### App runtime

`PresetRuntimeManager` 一次只擁有一個 committed runtime。切換時先在 detached canvas 上建立完整 candidate，成功替換 DOM 後才發布新 runtime 並清理舊 runtime；staging 或 commit 失敗時只清理 candidate，舊畫面、engine、Lively listener 與 RAF 保持運作。URL mode 切換與 WebGL context-loss recovery 都走同一條原子切換路徑。詳細順序見 `docs/runtime-lifecycle.md`。

### Config

`FoldedLatticeConfig` 位於 `src/core/config.ts`，只保留所有 preset 都能理解的共享設定：topology、physics、fields、memory、reveal、render 與 performance。每個 preset 由自己的 `createConfig()` 建立完整設定，並建立 `ModuleConfigStore`。

作品或 feature 專屬設定不再新增成 core config 的任意 optional 欄位。它們放在 feature 目錄，例如：

- `features/membrane/config.ts`：pulse、wave 與 legacy memory 設定
- `features/crease/config.ts`：crease 與 crease life 設定
- `features/tideArchive/config.ts`：contour 設定
- `features/wanderingInk/config.ts`：creature 設定
- `features/stressCartography/config.ts`：load、anchor、memory 與 palette 設定

### State

`src/core/state.ts` 只描述共享晶格：nodes、edges、triangles、fields、pointer、viewport 與時間。共享 mesh state 不應出現某個作品的 creature、crease 或其他專屬欄位。

可變的 feature runtime 存在 `ResourceStore`（`src/core/resources.ts`）中，以 feature 自己定義的 typed key 取用。目前的例子包括：

- `features/wanderingInk/state.ts` 的 creature、edge ink 與 wick scratch
- `features/crease/state.ts` 的 crease edges、crease field 與 node tags

這讓 topology rebuild 能以 `TopologyBuildResult.initializeResources` 初始化或替換相關 resource，而不必擴張共享 `SimulationState`。

Breathing Membrane 的 pulse 與 legacy channel 都已移出共享 mesh state：pulse 由 `MembranePulseRuntime.edgePulse` 保存，legacy 由 `MembraneLegacyRuntime.triangleLegacy` 與 `diffusionScratch` 保存，三者都存在 `ResourceStore`。

### System

`SimulationSystem` 在固定時間步更新 state，`FrameSystem` 在每個繪製 frame 更新非固定步驟的資料。system 透過 contract 接收 state 與 config，不知道目前是哪個 preset。

共享 system 位於 `src/core/fields`、`src/core/memory`、`src/core/reveal`、`src/core/simulation`；作品專屬 system 位於各自的 `src/features/` 目錄。preset 只在自己的定義中排列需要的系統。這使同一個 pressure、spring、memory 或 pointer 系統可被多個作品重用。

Wandering Ink 的 `config.ts`、`state.ts`、`types.ts`、`wanderer.ts`、`inkWick.ts` 與 `inkRenderer.ts` 現在都位於 `src/features/wanderingInk/`。其中前三者管理設定與 runtime 型別，後三者分別提供作品專屬的 simulation systems 與 renderer；它們只從 `core` 取用共享 contract、math、state、config 與 types。

Breathing Membrane 的 feature config、三個專屬 system：`membranePulse`、`membraneWave`、`legacyMemory`，以及 Canvas/WebGL renderer 與 shader，現在都位於 `src/features/membrane/`：

```text
src/features/membrane/
  config.ts
  state.ts
  topology.ts
  membranePulse.ts
  membraneWave.ts
  updateLegacy.ts
  canvasRenderer.ts
  webglMembraneRenderer.ts
  shaders/
    membrane.vert.glsl
    membrane.frag.glsl
```

Breathing Membrane 的 renderer 只依賴共享 core contract、math、state 與 types；WebGL fallback policy 仍由 preset 負責。Canvas 與 WebGL renderer 都透過 `pulseConfigKey` 的 optional `.get()` 取得 `PulseConfig.color`：Canvas 缺少設定時不繪製 pulse pass，WebGL 缺少設定時使用 renderer-local warm-star fallback `#e6d2a3`。Canvas renderer 另透過 `membranePulseRuntimeKey` 讀取 pulse resource，WebGL renderer 透過 `membraneLegacyRuntimeKey` 讀取 legacy resource；`aLegacy` / `vLegacy` shader interface 保持不變。

Membrane pulse color 位於 `PulseConfig.color`，Wandering Ink color 位於 `CreatureConfig.color`；兩者都不再放入共享 `ColorConfig`。共享 `ColorConfig` 只保留各 preset 都可理解的 neutral colors。

Breathing Membrane 的 `membraneWaveSystem`、`membranePulseSystem` 與 `legacyMemorySystem` 都以各自的 `ModuleConfigKey` 呼叫 `config.modules.require()` 取得必要設定；缺失時直接拋出對應的 `ModuleConfigStore` 錯誤，`enabled=false` 則在建立 scratch 或讀取 runtime 前 no-op。Canvas 與 WebGL renderer 是例外，保留 `pulseConfigKey` 的 optional `.get()`：Canvas 缺少設定時略過 pulse pass，WebGL 缺少設定時使用 `#e6d2a3` fallback。

Wandering Ink 的 color 位於 `CreatureConfig.color`，不再放入共享 `ColorConfig`。Ink renderer 透過 `creatureConfigKey` 的 optional `.get()` 讀取設定，並把 `inkColor` 納入 palette cache key；缺少 CreatureConfig 時使用 renderer-local fallback `#34425c`，同時不繪製 creature body。

Wandering Ink 的 `wandererSystem`、`inkWickSystem` 與 preset `applyMode()` 都以 `config.modules.require(creatureConfigKey)` 取得必要的 `CreatureConfig`；缺失時拋出 `Module config "wandering-ink-creature" is not available.`。`enabled=false` 讓兩個 system no-op，unknown mode 也不修改設定。Ink renderer 是例外，保留 optional `.get()` 以維持 palette fallback 與缺少 creature body 時的 graceful behavior。

Crease 是 Crumpled Paper 與 Tide Archive 共用的 feature，目錄目前包含：

```text
src/features/crease/
  config.ts
  state.ts
  creaseTopology.ts
  creaseLife.ts
```

```text
Crumpled Paper ─┐
                ├→ Crease feature
Tide Archive ───┘
```

Crease config、runtime、topology builder 與 lifecycle system 已移出 core；Paper 與 Tide Archive 的 renderer 也各自位於 feature 目錄，因此 core 已不再依賴 Crease feature。

Crumpled Paper 的專屬 renderer 位於：

```text
src/features/crumpledPaper/
  paperRenderer.ts
  webglPaperRenderer.ts
```

兩個 renderer 依賴共享的 core renderer contract、math、state、types，以及 Crease 的 config/runtime。WebGL fallback policy 仍由 Crumpled Paper preset 的 `createRenderer()` 負責；Canvas 與 WebGL Paper renderer 已不再位於 core。

Tide Archive 的專屬 contour renderer 位於：

```text
src/features/tideArchive/
  config.ts
  contourRenderer.ts
```

Contour renderer 是 Tide Archive 專屬的 renderer，讀取 Tide Archive contour config 與共享的 Crease runtime，將不可見的 fold heights 轉成 contour。它只依賴 core 的 renderer contract、math、state 與 viewport types；renderer ownership 與 factory 仍由 Tide Archive preset 負責。

### Preset

`PresetDefinition` 是一個作品的組合邊界，包含：

- canonical `id`、URL `aliases`、顯示名稱與描述
- `createConfig()` 與可選的 `applyMode()`
- `createRenderer()`
- `createPropertyBindings()`
- `topologyBuilder`
- fixed simulation systems 與 frame systems

目前的 preset 對應如下：

| Preset | 拓撲 | 主要顯示方式 | 專屬 feature |
| --- | --- | --- | --- |
| Breathing Membrane | Delaunay | WebGL membrane，Canvas fallback | pulse、wave、legacy memory |
| Crumpled Paper | crease topology | WebGL paper，Canvas fallback | crease、crease life |
| Wandering Ink | Delaunay | Canvas ink | creature、ink wick |
| Tide Archive | crease topology | Canvas contours | crease、contour archive |
| Stress Cartography | Delaunay | Canvas force paths | load routing、path memory |

### ResourceStore

`ResourceStore` 是 typed key/value 容器，負責 feature runtime 的生命週期邊界。feature 定義自己的 key 與 state factory，system 以 key 取得資源；core 不需要知道資源的具體型別或作品名稱。Membrane 以 `membranePulseRuntimeKey` 保存 `MembranePulseRuntime.edgePulse`，以 `membraneLegacyRuntimeKey` 保存 `MembraneLegacyRuntime`；拓撲重建時由 builder 的 `initializeResources` 建立與新 topology 對齊的 resource。

### ModuleConfigStore

`ModuleConfigStore` 是 feature 設定的 typed key/value 容器。preset 在 `createConfig()` 中寫入 feature config；system、topology builder 與 renderer 透過 feature key 取得設定。這與 `ResourceStore` 分開：前者是相對穩定、可由平台 binding 修改的設定，後者是每次模擬持續變化的 runtime 資料。

Crease topology builder 與 lifecycle system 都以 `config.modules.require(creaseConfigKey)` 取得必要設定；缺失時直接拋出 `Module config "crease-config" is not available.`。`life` 可以省略或設定 `enabled=false`，兩種情況都由 lifecycle system no-op。Paper renderer 則保留 `.get()`，對缺失的 Crease config 維持 graceful fallback。

### TopologyBuilder

`TopologyBuilder` 接收 viewport 與共享 config，回傳 `TopologyBuildResult`。結果包含通用的 `TopologyState`，也可提供 `initializeResources` 來初始化 feature runtime。Delaunay 與 crease topology 都遵守同一個 contract；引擎不需要知道使用哪一種幾何。

Breathing Membrane 的 `membraneTopologyBuilder` 包裝共享 Delaunay builder，在保留 base initializer 的同時初始化 pulse 與 legacy runtime；每次 topology rebuild 都替換 `edgePulse`、`triangleLegacy` 與 `diffusionScratch`，避免舊 mesh 的索引殘留。

### Renderer ownership

renderer 由 preset 的 `createRenderer()` 建立，並實作共享的 `Renderer` contract：`resize`、`render` 與 `dispose`。因此 renderer 可以讀取共享 state，也可以讀取自己 feature 的 module config/resource，但 renderer 選擇不放在 core 或 `main.ts` 的 preset id switch 裡。

需要 WebGL fallback 的 preset 在自己的 renderer factory 內替換 canvas 並回傳新的 canvas 與 renderer。app runtime manager 只接收 `PresetRendererResult`，不保存任何作品專屬的渲染判斷。

目前 `core/render` 不再讀取 Crease feature；Crumpled Paper 與 Tide Archive renderer 都位於各自的 feature 目錄。

Stress Cartography 全部位於 `src/features/stressCartography/`，只依賴 core contract、math、state、types 與共享 Delaunay builder：

```text
src/features/stressCartography/
  config.ts          load、anchor、memory 與 palette 設定
  state.ts           StressCartographyRuntime（每條 edge 的 flux、arrive、live、trace、memory）與 resource key
  lattice.ts         包裝共享 Delaunay builder，放置 anchors 並建立與 edges 對齊的 runtime
  loadSystem.ts      規劃 load、把力沿晶格 edge 導向 anchor、更新 live 與 memory、指標按壓
  stressRenderer.ts  Canvas 2D renderer：晶格、力走過的路徑地圖與正在傳導的力
```

它不使用 spring／integration systems，晶格也不移動。每次 load 出現時，`routeForce` 從 load 所在的 node 放出一束路徑：前兩步沿各自的方向散開，之後每一步選擇最順著「load 為源、anchor 為匯」偶極場的 edge；已被同一次 load 其他路徑使用的 edge 與 memory 高的 edge 會加分，所以路徑會匯成主幹，也會沿用以前走過的路。`flux` 記錄每條 edge 被幾條路徑使用，`arrive` 記錄力沿路徑到達它的距離，讓力像前緣一樣從 load 跑向 anchor。記憶分兩層：`trace` 是每條路徑都會留下的短期痕跡（半衰期約 20 秒）；`memory` 是長期記憶（半衰期約 10 分鐘），每次 load 開始時 `chooseRemembered` 只挑一條路（最常被其他路徑共用、或本來就熟悉的那條，有一半機會再加一條方向不同的），長期記憶只沿這一兩條路從受力點完整累積到 anchor，其他路徑只有走在本來就熟悉的 edge 上才會少量累積；越硬的 edge 再累積得越慢。比直線距離長 45% 以上的繞遠路徑在 routing 後就丟掉，留下的路徑存在 `runtime.paths`。路徑在受力點附近保留各自的方向、彼此稍微排斥，中段才開始合流與沿用舊路徑。renderer 把這些路徑合成一張分支圖：每段分支的 flux 相同，依 flux 決定線寬與亮度並分組描邊（同一次描邊裡重疊的線不會變亮，所以不能靠疊光）。路徑周圍的晶格邊依距離與前緣到達時間微亮。anchors 可以有重要度、loads 也可以集中在 hotspot，但預設差異很小、沒有 hotspot，loads 均勻隨機，第一次 load 從畫面另一側到主要 anchor；新的 runtime 會先以 `prewarmMemory` 模擬幾次 load（只累積 memory，不畫），所以開場就有淡淡的歷史。沒有 load 也沒有殘留 live 時，memory 與 trace 的衰退改成每秒套用一次。renderer 把 memory 與 trace（乘上 `traceOpacity`）取較大者畫成同一層。renderer 把晶格與 memory 快取在離屏 canvas，只在 memory 變化或每 2 秒淡出時重畫，沒有 load、也沒有殘留的 live 時完全不重繪。

### Property bindings

`src/core/propertyBindings.ts` 定義平台無關的 property binding 與 binding context。每個 preset 的 `createPropertyBindings(config)` 決定平台設定如何改變該 preset 的共享或 feature config；例如 node count 可以要求 topology rebuild，quality 可以要求 renderer refresh。

`src/wallpaper/lively.ts` 只負責：讀取 Lively 事件、尋找 binding、執行 binding、管理 debounce，以及將 preset selection 交回 app runtime manager。它不能直接操作 `creatureConfig`、`creaseConfig` 或其他 feature config。

### Platform adapters

`src/wallpaper/lively.ts` 與 `src/wallpaper/pointer.ts` 是平台邊界。Lively adapter 處理 `window.livelyPropertyListener`，pointer adapter 處理 DOM pointer event；兩者都透過 contract 呼叫引擎，不讓 core 依賴瀏覽器平台 API。未來若加入另一個 host，應新增 adapter 或 binding layer，而不是改寫 core system。

## 生命週期

```text
URL / platform event
        ↓
preset runtime manager
        ↓
  preset registry
        ↓
createConfig → createRenderer → createEngine
        ↓              ↓
topology builder   renderer.resize/render
        ↓
resource initialization
        ↓
fixed systems → frame systems → renderer
```

`createEngine()` 只負責通用的 animation loop、fixed timestep、resize/rebuild、render 與 dispose。preset 的資料與行為由 `PresetDefinition` 注入；切換 preset 時，runtime manager 先在 detached canvas 建立 candidate，DOM commit 成功後才清理舊 runtime，失敗則保留舊 runtime。