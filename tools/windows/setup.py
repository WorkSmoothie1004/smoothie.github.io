#!/usr/bin/env python3
"""Smoothie Studio 윈도우 설치 — 두 번째 단계.

install.ps1 이 ComfyUI 공식 묶음판을 푼 뒤, 그 안에 든 파이썬으로 이 파일을 부른다.
여기서 하는 일: 모델 파일 받기(끊기면 이어 받기)·크기와 해시 확인, 앱 복사, 실행 파일 만들기.

- 파이썬 기본 기능만 쓴다(묶음판의 파이썬은 이 파일 옆의 다른 파일을 불러오지 못한다).
- 모델 목록은 src/engines/comfy-workflows.js 와 같아야 한다. 점검(tests/smoke.mjs)이 둘을 맞춰 본다.
- 주소·크기·해시는 2026-12-17 에 Hugging Face 에서 확인한 값이다.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

APP_PORT = 8790
PORTABLE = 'ComfyUI_windows_portable'
HF = 'https://huggingface.co'
GB = 1e9

MODELS = {
    'video': [
        {'file': 'wan2.2_ti2v_5B_fp16.safetensors', 'folder': 'diffusion_models', 'size': 9999658848,
         'sha256': '456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e',
         'url': f'{HF}/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors'},
        {'file': 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', 'folder': 'text_encoders', 'size': 6735906897,
         'sha256': 'c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68',
         'url': f'{HF}/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors'},
        {'file': 'wan2.2_vae.safetensors', 'folder': 'vae', 'size': 1409400960,
         'sha256': 'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156',
         'url': f'{HF}/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors'},
        # 빠른 영상(FastWan 2.2 5B, 원본 Apache-2.0)을 LoRA로 뽑은 파일. 3번만 그려 몇 배 빨라진다
        {'file': 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors', 'folder': 'loras', 'size': 660874456,
         'sha256': '79290493711b022e1c6e655d803715cd8a91a75cdb139856cad46f354e2f681c',
         'url': f'{HF}/Kijai/WanVideo_comfy/resolve/main/FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors'},
        # 빠른 풀기: 그린 결과를 영상으로 푸는 작은 VAE(LightTAE, lightx2v/Autoencoders, Apache-2.0).
        # ComfyUI는 models/vae_approx 의 이 이름 그대로를 알아본다 — 이름을 바꾸지 않는다
        {'file': 'lighttaew2_2.safetensors', 'folder': 'vae_approx', 'size': 45684280,
         'sha256': '10124099e0c9864db4e6bcd0f09d822282753e553d344fcf2748cf50140ba16a',
         'url': f'{HF}/lightx2v/Autoencoders/resolve/main/lighttaew2_2.safetensors'},
    ],
    'image': [
        {'file': 'flux-2-klein-4b-fp8.safetensors', 'folder': 'diffusion_models', 'size': 4070624520,
         'sha256': '97ed34fe0567e436200f2faee3939b88f2b5d99f8af2a4dc16532c4245c0ccb6',
         'url': f'{HF}/black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors'},
        {'file': 'qwen_3_4b.safetensors', 'folder': 'text_encoders', 'size': 8044982048,
         'sha256': '6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a',
         'url': f'{HF}/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors'},
        {'file': 'flux2-vae.safetensors', 'folder': 'vae', 'size': 336211292,
         'sha256': '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3',
         'url': f'{HF}/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors'},
    ],
}
# 그래픽 카드 없는 PC 는 캐릭터 그림의 글 이해 모델을 작은 판(4비트·8비트를 섞어 줄인 공식 배포)으로 받는다.
# 원래 판(8GB)은 메모리 16GB 급에서 그림 모델과 함께 디스크 캐시에 남지 못해 그림마다 디스크에서 다시 읽었다(12/25 실측, ROADMAP).
# 앱은 그래픽 카드 없이 도는 ComfyUI 에서 이 파일이 있으면 먼저 고른다(comfy-workflows.js 의 KLEIN_CLIP_SMALL).
CPU_SMALLER = {
    'qwen_3_4b.safetensors': {
        'file': 'qwen_3_4b_fp4_flux2.safetensors', 'folder': 'text_encoders', 'size': 3848213998,
        'sha256': '3eab03a77adb0ee5304a4e677d5c10ac22f9049c1d7c894adca4f8bb39206ca8',
        'url': f'{HF}/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b_fp4_flux2.safetensors'},
}


def catalog_for(catalog, gpu):
    """그래픽 카드가 없으면(gpu == 'cpu') 작은 판이 있는 파일을 작은 판으로 바꾼 목록을 돌려준다."""
    if gpu != 'cpu':
        return catalog
    return {group: [CPU_SMALLER.get(m['file'], m) for m in items] for group, items in catalog.items()}


# 그래픽 카드 없는 PC용: 빠른 영상 LoRA 를 원래 5B 모델에 미리 합친 파일.
# 앱은 이름에 fastwan 이 든 모델 파일이 있으면 LoRA 대신 그것을 「빠르게」에 쓴다(comfy-workflows.js 의 FAST_UNET).
WAN_BASE = 'wan2.2_ti2v_5B_fp16.safetensors'
FAST_LORA = 'Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors'
FAST_MERGED = 'wan22-5b-fastwan-merged-fp8.safetensors'

CHOICES = {
    'all': ['video', 'image'],
    'video': ['video'],
    'image': ['image'],
    'none': [],
}
APP_PARTS = ['index.html', 'coi-sw.js', 'assets', 'src', 'vendor']
RETRIES = 8


class SetupError(Exception):
    pass


def say(text=''):
    print(text, flush=True)


def gb(n):
    return f'{n / GB:.1f}GB'


# ---------- 모델 받기 ----------

def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(8 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def remote_total(resp, have):
    """응답 머리말에서 파일 전체 크기를 읽는다. 모르면 None."""
    rng = resp.headers.get('Content-Range')  # bytes 100-999/1000
    if rng and '/' in rng:
        tail = rng.rsplit('/', 1)[1].strip()
        if tail.isdigit():
            return int(tail)
    length = resp.headers.get('Content-Length')
    if length and length.isdigit():
        return int(length) + (have if resp.status == 206 else 0)
    return None


def fetch(url, part, expect, label):
    """url 을 part 파일로 받는다. 끊기면 받은 데서부터 이어 받는다. 서버가 알려 준 전체 크기를 돌려준다."""
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if expect and have > expect:
        os.remove(part)
        have = 0
    total = expect
    wait = 3
    for attempt in range(1, RETRIES + 1):
        if total and have >= total:
            break
        try:
            headers = {'User-Agent': 'smoothie-studio-setup'}
            if have:
                headers['Range'] = f'bytes={have}-'
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=60) as resp:
                if have and resp.status != 206:  # 이어 받기를 받아 주지 않는 서버: 처음부터
                    have = 0
                seen = remote_total(resp, have)
                if seen:
                    total = seen
                started, last, base = time.time(), 0.0, have
                with open(part, 'ab' if have else 'wb') as out:
                    while True:
                        chunk = resp.read(1 << 20)
                        if not chunk:
                            break
                        out.write(chunk)
                        have += len(chunk)
                        now = time.time()
                        if now - last >= 0.5:
                            last = now
                            speed = (have - base) / max(now - started, 0.001)
                            left = f', 남은 시간 약 {max(1, round((total - have) / speed / 60))}분' if total and speed > 0 else ''
                            pct = f' ({have * 100 // total}%)' if total else ''
                            print(f'\r    {gb(have)} / {gb(total) if total else "?"}{pct}  {speed / 1e6:.1f}MB/초{left}      ', end='', flush=True)
            print('\r' + ' ' * 78 + '\r', end='', flush=True)
            if not total or have >= total:
                break
            raise ConnectionError('연결이 중간에 끊겼습니다')
        except (urllib.error.HTTPError,) as err:
            print()
            if err.code in (401, 403, 404):
                raise SetupError(f'{label}: 서버가 파일을 주지 않습니다 (HTTP {err.code}). 주소가 바뀌었을 수 있습니다: {url}')
            if err.code == 416 and have:  # 받아 둔 조각이 원본보다 크다: 처음부터
                os.remove(part)
                have = 0
            say(f'    서버 응답 {err.code} - {wait}초 뒤 다시 시도합니다 ({attempt}/{RETRIES})')
        except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as err:
            print()
            say(f'    받는 중 끊김: {err} - {wait}초 뒤 이어 받습니다 ({attempt}/{RETRIES})')
        if attempt == RETRIES:
            raise SetupError(f'{label}: 여러 번 시도했지만 받지 못했습니다. 인터넷을 확인하고 설치를 다시 실행하면 이어 받습니다.')
        time.sleep(wait)
        wait = min(wait * 2, 60)
    return total or have


def get_model(model, models_dir):
    """모델 파일 하나를 제자리에 둔다. 'have'(이미 있음) / 'kept'(다른 파일이 있어 그대로 둠) / 'new'(받음) 을 돌려준다."""
    folder = os.path.join(models_dir, model['folder'])
    os.makedirs(folder, exist_ok=True)
    dest = os.path.join(folder, model['file'])
    size, digest = model.get('size'), model.get('sha256')
    if os.path.exists(dest):
        if not size or os.path.getsize(dest) == size:
            say(f'  [OK] 이미 있음: {model["file"]}')
            return 'have'
        say(f'  ! 같은 이름의 다른 파일이 있어 그대로 둡니다: {dest}')
        return 'kept'
    say(f'  받는 중: {model["file"]} ({gb(size) if size else "크기 모름"})')
    part = dest + '.part'
    total = fetch(model['url'], part, size, model['file'])
    got = os.path.getsize(part)
    if got != total:
        raise SetupError(f'{model["file"]}: 받은 크기({got})가 원본({total})과 다릅니다. 설치를 다시 실행해 주세요.')
    if size and total != size:
        say(f'    ! 원본 파일이 바뀐 것 같습니다(예상 {size}, 실제 {total}). 받은 그대로 씁니다.')
    elif digest:
        say('    받은 파일을 확인하는 중...')
        if sha256_of(part) != digest:
            os.remove(part)
            raise SetupError(f'{model["file"]}: 받은 파일이 원본과 다릅니다(깨졌을 수 있음). 지웠으니 설치를 다시 실행해 주세요.')
    os.replace(part, dest)
    say(f'  [OK] 받음: {model["file"]}')
    return 'new'


def missing_bytes(models, models_dir):
    need = 0
    for m in models:
        dest = os.path.join(models_dir, m['folder'], m['file'])
        if os.path.exists(dest):
            continue
        part = dest + '.part'
        need += max(0, (m.get('size') or 0) - (os.path.getsize(part) if os.path.exists(part) else 0))
    return need


def pick_models(catalog, choice, assume_yes):
    if choice is None:
        if assume_yes:
            choice = 'all'
        else:
            video = sum(m.get('size') or 0 for m in catalog.get('video', []))
            image = sum(m.get('size') or 0 for m in catalog.get('image', []))
            say('어떤 모델을 받을까요?')
            say(f'  1) 영상 + 캐릭터 그림  (약 {gb(video + image)})  <- 권장')
            say(f'  2) 영상만             (약 {gb(video)})')
            say(f'  3) 캐릭터 그림만       (약 {gb(image)})')
            say('  4) 지금은 받지 않기')
            answer = input('번호를 누르고 Enter [1]: ').strip() or '1'
            choice = {'1': 'all', '2': 'video', '3': 'image', '4': 'none'}.get(answer, 'all')
    if choice not in CHOICES:
        raise SetupError(f'--models 는 {", ".join(CHOICES)} 중 하나여야 합니다.')
    return [m for group in CHOICES[choice] for m in catalog.get(group, [])]


# ---------- 앱 복사·실행 파일 ----------

def copy_app(app_src, app_dst):
    if not os.path.isfile(os.path.join(app_src, 'index.html')):
        raise SetupError(f'앱 폴더가 아닙니다(index.html 없음): {app_src}')
    os.makedirs(app_dst, exist_ok=True)
    for name in APP_PARTS:
        src, dst = os.path.join(app_src, name), os.path.join(app_dst, name)
        if os.path.isdir(src):
            shutil.copytree(src, dst, dirs_exist_ok=True)
        elif os.path.isfile(src):
            shutil.copy2(src, dst)
        else:
            raise SetupError(f'앱 파일이 빠져 있습니다: {src}')
    shutil.copy2(os.path.join(app_src, 'tools', 'serve.py'), os.path.join(app_dst, 'serve.py'))


# 그래픽 카드 없는 PC 에서 ComfyUI 를 켜는 옵션. 개발 환경(CPU 4코어, 메모리 13GB 한도)에서 잰 숫자는 모두 이 옵션으로 쟀다.
#  --fp8_e4m3fn-unet : 그리는 모델을 8비트로 들고 있는다. 없으면 CPU 에서는 32비트로 풀어 영상 모델 하나가 20GB 가 되어
#                      메모리 15GB 에서 꺼졌다(12/17).
#  --cache-none      : 작업이 끝나면 모델을 내려놓는다. 글 이해 모델과 그리는 모델을 함께 들고 있으면 메모리가 넘쳤다(12/17, 12/23).
#                      대신 작업마다 모델 파일을 다시 읽는다.
CPU_FLAGS = ' --cpu --fp8_e4m3fn-unet --cache-none'


def launcher_text(gpu):
    """실행 파일(.bat) 내용. 명령 줄은 영문만 쓰고, 안내 글은 UTF-8 로 둔다(chcp 65001)."""
    py = f'{PORTABLE}\\python_embeded\\python.exe'
    extra = CPU_FLAGS if gpu == 'cpu' else ''
    origin = f'http://127.0.0.1:{APP_PORT}'
    lines = [
        '@echo off',
        'chcp 65001 >nul',
        'title Smoothie Studio',
        'cd /d "%~dp0"',
        'echo.',
        f'echo   Smoothie Studio 를 켭니다.  앱 주소: {origin}/',
        'echo   이 검은 창이 ComfyUI 입니다. 쓰는 동안 닫지 마세요.',
        'echo   아래에 "To see the GUI go to" 가 보이면 앱의 [AI 영상] 탭에서 [연결 확인] 을 누르세요.',
        'echo.',
        f'start "Smoothie app" /min "{py}" -s "app\\serve.py" {APP_PORT}',
        'timeout /t 2 /nobreak >nul',
        f'start "" "{origin}/"',
        f'"{py}" -s "{PORTABLE}\\ComfyUI\\main.py" --windows-standalone-build --disable-auto-launch --enable-cors-header {origin}{extra}',
        'echo.',
        'echo   ComfyUI 가 꺼졌습니다. 켜지지 않았다면 그래픽 카드 드라이버를 최신으로 올린 뒤 다시 실행해 보세요.',
        'pause',
        '',
    ]
    return '\r\n'.join(lines)


def merge_fastwan(models_dir):
    """그래픽 카드 없는 PC 용: 빠른 영상 LoRA 를 원래 5B 모델에 미리 합쳐 파일 하나(5GB)로 둔다.
    CPU 에서는 ComfyUI 가 LoRA 를 덧입히는 동안 원래 무게를 따로 들고 있어 메모리가 모자라 꺼졌다(개발 환경 13GB 한도에서 두 번, 12/20).
    합치는 식은 ComfyUI 의 LoRA 적용과 같다: 무게 += (up @ down) * (alpha / rank), 무게 += diff, 치우침 += diff_b.
    큰 무게(2차원 이상)는 --fp8_e4m3fn-unet 으로 읽을 때와 같은 8비트(fp8)로, 나머지는 16비트로 저장한다.
    개발 환경에서 같은 두 파일로 만든 결과가 12/20 에 실제로 영상을 만든 합친 파일과 바이트까지 같았다(12/23).
    돌려주는 값: 'made' / 'exists' / 'missing'(재료 파일 없음) / 'failed'"""
    base_p = os.path.join(models_dir, 'diffusion_models', WAN_BASE)
    lora_p = os.path.join(models_dir, 'loras', FAST_LORA)
    out_p = os.path.join(models_dir, 'diffusion_models', FAST_MERGED)
    if os.path.isfile(out_p):
        say(f'  [OK] {FAST_MERGED} (이미 있음)')
        return 'exists'
    if not (os.path.isfile(base_p) and os.path.isfile(lora_p)):
        return 'missing'
    say('그래픽 카드 없는 PC 용으로 빠른 영상 파일을 미리 합칩니다 (몇 분 걸립니다, 메모리 약 6GB)...')
    try:
        import torch
        from safetensors import safe_open
        from safetensors.torch import save_file
    except Exception as e:  # 이 파이썬에 torch 가 없다 (ComfyUI 묶음판의 파이썬에는 있다)
        say(f'  ! 합치지 못했습니다: {e}')
        say('    「빠르게」 영상은 LoRA 를 덧입혀 만들게 되며, 메모리가 모자라면 실패할 수 있습니다.')
        return 'failed'
    part = out_p + '.part'
    try:
        lora = safe_open(lora_p, 'pt')
        base = safe_open(base_p, 'pt')
        lk = set(lora.keys())
        used = set()
        out = {}
        n_lora = 0
        pre = 'diffusion_model.'
        for k in base.keys():
            w = base.get_tensor(k)
            wf = None
            if k.endswith('.weight') and pre + k[:-7] + '.lora_up.weight' in lk:
                s = pre + k[:-7]
                up = lora.get_tensor(s + '.lora_up.weight').float()
                down = lora.get_tensor(s + '.lora_down.weight').float()
                scale = 1.0
                if s + '.alpha' in lk:
                    scale = float(lora.get_tensor(s + '.alpha')) / down.shape[0]
                    used.add(s + '.alpha')
                wf = w.float() + (up.flatten(1) @ down.flatten(1)).reshape(w.shape) * scale
                used.update({s + '.lora_up.weight', s + '.lora_down.weight'})
                n_lora += 1
            elif k.endswith('.weight') and pre + k[:-7] + '.diff' in lk:
                wf = w.float() + lora.get_tensor(pre + k[:-7] + '.diff').float().reshape(w.shape)
                used.add(pre + k[:-7] + '.diff')
            elif k.endswith('.bias') and pre + k[:-5] + '.diff_b' in lk:
                wf = w.float() + lora.get_tensor(pre + k[:-5] + '.diff_b').float().reshape(w.shape)
                used.add(pre + k[:-5] + '.diff_b')
            elif pre + k + '.diff' in lk:
                wf = w.float() + lora.get_tensor(pre + k + '.diff').float().reshape(w.shape)
                used.add(pre + k + '.diff')
            t = wf if wf is not None else w.float()
            big = t.ndim >= 2 and k.endswith('.weight') and t.shape[0] > 64
            out[k] = t.to(torch.float8_e4m3fn) if big else t.to(torch.float16)
        if not n_lora:
            raise SetupError('LoRA 가 원래 모델의 어느 자리에도 맞지 않습니다')
        save_file(out, part)
        os.replace(part, out_p)
    except Exception as e:
        if os.path.exists(part):
            os.remove(part)
        say(f'  ! 합치지 못했습니다: {e}')
        say('    「빠르게」 영상은 LoRA 를 덧입혀 만들게 되며, 메모리가 모자라면 실패할 수 있습니다.')
        return 'failed'
    say(f'  [OK] {FAST_MERGED} ({gb(os.path.getsize(out_p))}, LoRA {n_lora}곳, 쓰지 않은 LoRA 조각 {len(lk - used)}개)')
    return 'made'


def write_launcher(root, gpu):
    path = os.path.join(root, 'Smoothie-Start.bat')
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(launcher_text(gpu))
    return path


def desktop_dir():
    """바탕 화면 폴더(원드라이브로 옮겨져 있어도 찾는다). 윈도우가 아니면 None."""
    if os.name != 'nt':
        return None
    try:
        import winreg
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders')
        value, _ = winreg.QueryValueEx(key, 'Desktop')
        folder = os.path.expandvars(value)
        return folder if os.path.isdir(folder) else None
    except Exception:  # 바로 가기는 없어도 된다
        return None


def write_desktop_shortcut(launcher, folder):
    """바탕 화면에 실행 파일을 부르는 작은 파일을 둔다. 못 만들면 None."""
    if not folder or not launcher.isascii():
        return None
    try:
        path = os.path.join(folder, 'Smoothie Studio.bat')
        with open(path, 'w', encoding='ascii', newline='') as f:
            f.write('\r\n'.join(['@echo off', f'call "{launcher}"', '']))
        return path
    except Exception:
        return None


# ---------- 그래픽 카드 확인 ----------

def check_cuda():
    """묶음판의 파이썬(torch)이 NVIDIA 그래픽 카드를 실제로 쓰는지 본다."""
    code = ("import json,torch;ok=torch.cuda.is_available();"
            "print(json.dumps({'ok':ok,'name':torch.cuda.get_device_name(0) if ok else '',"
            "'vram':torch.cuda.get_device_properties(0).total_memory if ok else 0,'torch':torch.__version__}))")
    try:
        out = subprocess.run([sys.executable, '-s', '-c', code], capture_output=True, text=True, timeout=300)
        return json.loads(out.stdout.strip().splitlines()[-1])
    except Exception as err:
        return {'ok': False, 'error': str(err)}


# ---------- 시작 ----------

def run(argv=None):
    ap = argparse.ArgumentParser(description='Smoothie Studio 윈도우 설치 2단계')
    ap.add_argument('--dir', help='설치 폴더 (ComfyUI_windows_portable 이 풀린 곳)')
    ap.add_argument('--app', help='앱 원본 폴더 (index.html 이 있는 곳)')
    ap.add_argument('--gpu', default='nvidia', help='nvidia / nvidia_cu126 / amd / intel / cpu')
    ap.add_argument('--models', default=None, help='all / video / image / none (안 주면 물어본다)')
    ap.add_argument('--models-json', default=None, help='모델 목록을 바꿔 끼운다 (점검용)')
    ap.add_argument('--yes', action='store_true', help='묻지 않고 진행')
    ap.add_argument('--no-gpu-check', action='store_true')
    ap.add_argument('--no-desktop', action='store_true')
    ap.add_argument('--print-models', action='store_true', help='받을 모델 목록만 JSON 으로 보여 주고 끝낸다 (점검용)')
    args = ap.parse_args(argv)

    if args.print_models:
        print(json.dumps(catalog_for(MODELS, args.gpu)))
        return 0
    if not args.dir or not args.app:
        raise SetupError('--dir 와 --app 이 필요합니다.')

    root = os.path.abspath(args.dir)
    comfy = os.path.join(root, PORTABLE, 'ComfyUI')
    if not os.path.isfile(os.path.join(comfy, 'main.py')):
        raise SetupError(f'ComfyUI 가 풀려 있지 않습니다: {comfy}')
    models_dir = os.path.join(comfy, 'models')

    catalog = MODELS
    if args.models_json:
        with open(args.models_json, encoding='utf-8') as f:
            catalog = json.load(f)
    catalog = catalog_for(catalog, args.gpu)

    if args.gpu.startswith('nvidia') and not args.no_gpu_check:
        say('그래픽 카드를 ComfyUI 가 쓸 수 있는지 확인합니다...')
        info = check_cuda()
        if info.get('ok'):
            say(f'  [OK] {info["name"]} ({info["vram"] / 2**30:.0f}GB), torch {info.get("torch", "")}')
        else:
            say('  ! 그래픽 카드를 쓰지 못하고 있습니다. NVIDIA 드라이버를 최신으로 올린 뒤 실행 파일을 다시 켜 보세요.')
            if info.get('error'):
                say(f'    ({info["error"]})')
        say()

    wanted = pick_models(catalog, args.models, args.yes)
    need = missing_bytes(wanted, models_dir)
    free = shutil.disk_usage(root).free
    if need + 1 * GB > free:
        raise SetupError(f'디스크 공간이 모자랍니다. 필요 {gb(need + GB)}, 남은 공간 {gb(free)}. 공간을 비우거나 모델을 적게 골라 다시 실행해 주세요.')
    if wanted:
        say(f'모델 파일 {len(wanted)}개를 받습니다 (받을 양 {gb(need)}). 끊겨도 다시 실행하면 이어 받습니다.')
    results = [get_model(m, models_dir) for m in wanted]
    if args.gpu == 'cpu':
        say()
        merge_fastwan(models_dir)

    say()
    say('앱을 복사하고 실행 파일을 만듭니다...')
    copy_app(os.path.abspath(args.app), os.path.join(root, 'app'))
    launcher = write_launcher(root, args.gpu)
    shortcut = None if args.no_desktop else write_desktop_shortcut(launcher, desktop_dir())

    say()
    say('설치가 끝났습니다.')
    say(f'  켜기: {shortcut or launcher} 를 두 번 누르세요.')
    if shortcut:
        say(f'  (실제 파일: {launcher})')
    say(f'  앱이 브라우저에서 열리면 [AI 영상] 탭에서 [연결 확인] 을 누르세요. 앱 주소: http://127.0.0.1:{APP_PORT}/')
    if 'kept' in results:
        say('  ! 이름이 같은 다른 모델 파일이 있어 건드리지 않은 것이 있습니다(위 안내 참고).')
    if args.gpu == 'cpu':
        for big, small in CPU_SMALLER.items():
            old = os.path.join(models_dir, small['folder'], big)
            if os.path.exists(old) and os.path.exists(os.path.join(models_dir, small['folder'], small['file'])):
                say(f'  예전에 받은 {big} ({gb(os.path.getsize(old))}) 는 이제 쓰지 않습니다. 디스크가 모자라면 지워도 됩니다.')
    if not wanted:
        say('  모델을 받지 않았습니다. 나중에 설치 파일을 다시 실행하면 받을 수 있습니다.')
    return 0


def main():
    # 출력이 창이 아니라 파일·다른 프로그램으로 갈 때(윈도우 기본 글자표 cp949) 없는 글자 때문에 멈추지 않게 한다.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors='replace')
        except Exception:
            pass
    try:
        return run()
    except SetupError as err:
        say()
        say(f'설치를 끝내지 못했습니다: {err}')
        return 1
    except KeyboardInterrupt:
        say()
        say('멈췄습니다. 다시 실행하면 받던 데서부터 이어 갑니다.')
        return 1


if __name__ == '__main__':
    sys.exit(main())
