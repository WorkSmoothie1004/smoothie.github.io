// 스테이지: 미리보기 캔버스 + 재생 컨트롤 + 내보내기. 영상 탭과 씬빌더 탭이 하나의 캔버스를 함께 쓴다.
import { Renderer } from '../video/renderer.js';
import { SourceManager } from '../video/sources.js';
import { frameAt, layout, assetIdsOf } from '../video/timeline.js';
import { exportVideo } from '../video/exporter.js';
import { AudioPreview, renderMix } from '../video/audio.js';
import { placeCaptions, captionAt, drawCaption, loadCaptionFont, captionFontReady } from '../video/captions.js';
import { FX_DEFAULTS } from '../video/fx.js';
import { state, outputDims } from '../state.js';
import { bus, el, fmtTime, fmtBytes, toast, downloadBlob, makeThumb } from '../lib/util.js';
import { addVideoAsset, addImageAsset } from '../lib/assets.js';
import { depthStatus } from '../engines/depth.js';

const PREVIEW_SHORT = 720;

class Stage {
  constructor() {
    this.mode = 'draft'; // 'draft'(영상 탭의 샷 하나) | 'scene'(씬빌더 전체)
    this.time = 0;
    this.playing = false;
    this.exporting = false;
    this._refreshToken = 0;

    this.canvas = el('canvas', { class: 'stage-canvas', width: 1280, height: 720 });
    this.empty = el('div', { class: 'stage-empty' }, el('div', { class: 'stage-empty-icon' }, '🎬'), el('p', {}, '이미지를 고르면 여기에서 바로 움직임을 볼 수 있어요'));
    this.progress = el('div', { class: 'stage-progress', hidden: true });
    this.playBtn = el('button', { class: 'btn icon-btn', title: '재생/일시정지 (스페이스)', 'aria-label': '재생', onclick: () => this.toggle() }, '▶');
    this.scrub = el('input', { type: 'range', class: 'scrub', min: 0, max: 1000, value: 0, 'aria-label': '재생 위치', oninput: () => this.seek((this.scrub.value / 1000) * this.total()) });
    this.timeLabel = el('span', { class: 'time-label' }, '0:00.0 / 0:00.0');
    this.depthChip = el('span', { class: 'chip chip-muted', title: '깊이 맵 상태' }, '');
    this.depthBtn = el('button', {
      class: 'btn btn-small', title: 'AI가 읽은 깊이 맵 보기 (밝을수록 가까움)', 'aria-pressed': 'false',
      onclick: () => {
        if (!this.renderer) return;
        this.renderer.showDepth = !this.renderer.showDepth;
        this.depthBtn.classList.toggle('btn-accent', this.renderer.showDepth);
        this.depthBtn.setAttribute('aria-pressed', String(this.renderer.showDepth));
        this.draw();
      },
    }, '깊이 보기');
    this.root = el(
      'div',
      { class: 'stage' },
      el('div', { class: 'stage-frame' }, this.canvas, this.empty, this.progress),
      el('div', { class: 'transport' }, this.playBtn, this.scrub, this.timeLabel, this.depthChip, this.depthBtn)
    );

    try {
      this.renderer = new Renderer(this.canvas);
      this.sources = new SourceManager(this.renderer);
    } catch (e) {
      this.error = e.message;
      this.empty.replaceChildren(el('p', {}, e.message));
    }

    bus.on('depth:updated', () => { this._updateDepthChip(); if (!this.playing) this.draw(); });
    bus.on('source:ready', () => { if (!this.playing) this.draw(); });
    bus.on('depth:status', () => this._updateDepthChip());
    bus.on('draft:changed', () => this.mode === 'draft' && this.refresh());
    bus.on('shots:changed', () => this.mode === 'scene' && this.refresh());
    bus.on('output:changed', () => this.refresh());
    bus.on('captions:changed', () => { if (!this.playing) this.draw(); });
    // 자막 글꼴이 읽히면 떠 있던 자막을 그 글꼴로 다시 그린다
    loadCaptionFont().then(() => { if (!this.playing) this.draw(); });
    // 미리 듣기: 씬빌더에서 재생하는 동안 샷이나 소리가 바뀌면 바뀐 대로 다시 건다
    this.audio = new AudioPreview();
    bus.on('shots:changed', () => this._playAudio());
    bus.on('audio:changed', () => this._playAudio());
  }

  /** 지금 시각부터 소리를 (다시) 건다. 씬빌더에서 재생 중일 때만. */
  _playAudio() {
    if (!this.playing || this.mode !== 'scene') return;
    this.audio.start(state.shots, state.audio.tracks, () => this.time, () => this.playing && this.mode === 'scene')
      .catch((e) => console.warn('[audio] 미리 듣기 실패:', e.message));
  }

  /** 씬빌더에서 시각 t 에 보일 자막({cap, text, alpha}). 없거나 자막을 꺼 두었으면 null */
  captionAt(t = this.time) {
    const c = state.captions;
    if (this.mode !== 'scene' || !c.on || !c.items.length) return null;
    return captionAt(placeCaptions(c.items, layout(state.shots).items), t);
  }

  /** 방금 그린 장면 위에 자막을 덧그린다. 글자 그림은 글이나 모양이 바뀔 때만 새로 만든다. */
  _drawCaption(t) {
    const hit = this.captionAt(t);
    if (!hit) return;
    const { width, height } = this.renderer;
    const c = state.captions;
    const key = [hit.text, width, height, c.size, c.pos, c.look, captionFontReady()].join('\u0001');
    if (key !== this._capKey) {
      this._capCanvas ||= document.createElement('canvas');
      this._capCanvas.width = width;
      this._capCanvas.height = height;
      drawCaption(this._capCanvas.getContext('2d'), width, height, hit.text, c);
      this.renderer.setOverlay(this._capCanvas);
      this._capKey = key;
    }
    this.renderer.drawOverlay(hit.alpha);
  }

  shots() {
    return this.mode === 'draft' ? [state.draft] : state.shots;
  }
  total() {
    return layout(this.shots()).total;
  }

  /** 스테이지를 다른 탭의 컨테이너로 옮긴다 */
  mount(container, mode) {
    if (this.mode !== mode) {
      this.pause();
      this.time = 0;
    }
    this.mode = mode;
    container.append(this.root);
    this.refresh();
  }

  async refresh() {
    if (!this.renderer || this.exporting) return;
    const token = ++this._refreshToken;
    const { width, height } = outputDims(PREVIEW_SHORT);
    this.renderer.setSize(width, height);
    this.canvas.style.aspectRatio = `${width} / ${height}`;
    const ids = assetIdsOf(this.shots());
    this.empty.hidden = ids.length > 0;
    this.time = Math.min(this.time, Math.max(0, this.total()));
    this.draw();
    try {
      await this.sources.ensureAll(ids);
    } catch (e) {
      toast(e.message, 'error');
    }
    if (token === this._refreshToken) {
      this._updateDepthChip();
      this.draw();
    }
  }

  draw() {
    if (!this.renderer || this.exporting) return;
    const shots = this.shots();
    const frame = frameAt(shots, this.time, this.sources.get, this.renderer.aspect);
    this.sources.syncVideos(frame, this.playing); // 영상 클립을 지금 시각에 맞춘다(장면이 늦게 준비되면 다시 그려진다)
    this.renderer.render(frame);
    if (frame) this._drawCaption(this.time);
    const total = this.total();
    this.scrub.value = total > 0 ? Math.round((this.time / total) * 1000) : 0;
    this.timeLabel.textContent = `${fmtTime(this.time)} / ${fmtTime(total)}`;
    bus.emit('stage:time', { time: this.time, shotIndex: frame?.shotIndex ?? -1 });
  }

  _updateDepthChip() {
    if (!this.sources) return;
    // 영상 클립은 깊이를 쓰지 않으므로 그림 샷만 센다
    const ids = assetIdsOf(this.shots()).filter((id) => !this.sources.isClip(id));
    this.depthBtn.hidden = !ids.length && assetIdsOf(this.shots()).length > 0;
    if (!ids.length) { this.depthChip.className = 'chip chip-muted'; this.depthChip.textContent = ''; return; }
    const pending = this.sources.hasPendingDepth(ids);
    const allAI = ids.every((id) => this.sources.depthKind(id) === 'ai');
    this.depthChip.className = 'chip ' + (allAI ? 'chip-ok' : pending ? 'chip-busy' : 'chip-muted');
    this.depthChip.textContent = allAI ? '🧠 AI 깊이 적용됨' : pending ? depthStatus.message || '깊이 계산 중…' : '간이 깊이';
  }

  play() {
    if (this.playing || !this.renderer) return;
    if (!assetIdsOf(this.shots()).length) return;
    this.playing = true;
    this.playBtn.textContent = '⏸';
    this._last = performance.now();
    if (this.time >= this.total() - 0.02) this.time = 0;
    this._playAudio();
    const tick = (now) => {
      if (!this.playing) return;
      // 소리가 나는 동안에는 소리 시계를 따른다(화면이 버벅여도 소리와 그림이 어긋나지 않게)
      this.time = this.audio.clock() ?? this.time + Math.min(0.1, (now - this._last) / 1000);
      this._last = now;
      const total = this.total();
      if (this.time >= total) {
        this.time = total > 0 ? this.time % total : 0;
        this._playAudio(); // 처음으로 돌아갔으니 소리도 처음부터
      }
      this.draw();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  pause() {
    this.playing = false;
    this.playBtn.textContent = '▶';
    this.sources?.pauseVideos();
    this.audio.stop();
  }
  toggle() {
    this.playing ? this.pause() : this.play();
  }
  seek(t) {
    this.time = Math.max(0, Math.min(t, this.total()));
    this._playAudio();
    this.draw();
  }

  /** 현재 프레임을 이미지로 갤러리에 저장 (효과 제외 옵션) */
  async snapshotToGallery({ withFx = true, time = this.time, meta = {} } = {}) {
    const full = outputDims(); // 미리보기 크기가 아니라 출력 해상도로 저장
    this.renderer.setSize(full.width, full.height);
    const frame = frameAt(this.shots(), time, this.sources.get, this.renderer.aspect);
    if (!frame) return null;
    if (!withFx) frame.fx = FX_DEFAULTS;
    await this.sources.seekVideos(frame);
    this.renderer.render(frame);
    const blob = await this.renderer.snapshot('image/png');
    this.refresh();
    return addImageAsset(blob, { source: 'snapshot', ...meta });
  }

  async exportVideo() {
    if (this.exporting || !this.renderer) return;
    const shots = this.shots();
    const ids = assetIdsOf(shots);
    if (!ids.length) return toast('먼저 이미지를 선택해 주세요', 'warn');
    this.pause();
    const ctrl = new AbortController();
    const label = el('span', {}, '준비 중…');
    const bar = el('div', { class: 'bar' }, el('i'));
    this.progress.replaceChildren(label, bar, el('button', { class: 'btn btn-small', onclick: () => ctrl.abort() }, '취소'));
    this.progress.hidden = false;
    try {
      await this.sources.ensureAll(ids);
      await loadCaptionFont(); // 내보내는 영상의 자막도 함께 실은 글꼴로 찍는다 (못 읽으면 PC 글꼴)
      if (this.sources.hasPendingDepth(ids)) {
        label.textContent = 'AI 깊이 계산을 기다리는 중…';
        await this.sources.settle(ids);
      }
      // 씬빌더: 영상 클립의 소리와 얹은 소리를 먼저 한 덩어리로 섞어 둔다
      let mix = null;
      let mixFailed = false;
      if (this.mode === 'scene') {
        label.textContent = '소리를 섞는 중…';
        try {
          mix = await renderMix(shots, state.audio.tracks);
        } catch (e) {
          console.warn('[audio] 소리 섞기 실패:', e);
          mixFailed = true;
        }
      }
      this.exporting = true;
      this.renderer.showDepth = false;
      this.depthBtn.classList.remove('btn-accent');
      const full = outputDims();
      this.renderer.setSize(full.width, full.height);
      const aspect = this.renderer.aspect;
      const duration = layout(shots).total;
      const result = await exportVideo({
        canvas: this.canvas,
        // 영상 클립이 있으면 그 시각의 장면을 정확히 찾아 올린 다음에 그린다
        drawFrame: async (t) => {
          const frame = frameAt(shots, t, this.sources.get, aspect);
          await this.sources.seekVideos(frame);
          this.renderer.render(frame);
          this._drawCaption(t); // 자막도 미리보기와 같은 그림으로 함께 찍는다
        },
        duration,
        fps: state.output.fps,
        audio: mix,
        signal: ctrl.signal,
        onProgress: (r) => {
          label.textContent = `영상 만드는 중… ${Math.round(r * 100)}%`;
          bar.firstChild.style.width = `${r * 100}%`;
        },
      });
      const cover = frameAt(shots, Math.min(duration * 0.5, 1), this.sources.get, aspect);
      await this.sources.seekVideos(cover);
      this.renderer.render(cover);
      const thumb = await makeThumb(await this.renderer.snapshot('image/jpeg'));
      await addVideoAsset(result.blob, thumb, {
        width: full.width, height: full.height, fps: state.output.fps, duration, ext: result.ext, codec: result.codec,
        shots: shots.length, clips: shots.filter((x) => x.kind === 'clip').length || undefined,
        audio: result.audioCodec || undefined,
        captions: (this.mode === 'scene' && state.captions.on && placeCaptions(state.captions.items, layout(shots).items).length) || undefined,
      });
      downloadBlob(result.blob, `smoothie-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${result.ext}`);
      toast(`영상 완성! ${result.ext.toUpperCase()} · ${full.width}×${full.height}${result.audioCodec ? ' · 소리 포함' : ''} · ${fmtBytes(result.blob.size)} — 갤러리에도 저장했어요`, 'ok', 6000);
      if (result.audioDropped) toast('이 브라우저는 소리를 영상 파일에 함께 넣지 못해 영상만 내보냈습니다. 최신 Chrome·Edge에서 다시 내보내 보세요.', 'warn', 9000);
      else if (mixFailed) toast('소리를 섞지 못해 영상만 내보냈습니다. 소리 파일이 너무 길거나 메모리가 모자랄 수 있어요.', 'warn', 9000);
      return result;
    } catch (e) {
      if (e.name === 'AbortError') toast('내보내기를 취소했습니다', 'warn');
      else {
        console.error(e);
        toast('내보내기 실패: ' + e.message, 'error', 7000);
      }
    } finally {
      this.exporting = false;
      this.progress.hidden = true;
      this.refresh();
    }
  }
}

export const stage = new Stage();
