# vendor/models/realesr-general-x4v3.onnx 를 만든 스크립트 (기록용. 사이트 실행에는 필요 없다)
# 공식 가중치 realesr-general-x4v3.pth (SRVGGNetCompact, BSD-3) 를 torch 없이 읽어 ONNX 로 옮긴다.
# pickle 은 텐서 복원에 필요한 이름만 허용하는 제한된 unpickler 로 읽는다.
#   원본: https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth
#   sha256 8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292
#   사용: pip install onnx numpy && python3 tools/convert_esrgan.py realesr-general-x4v3.pth vendor/models/realesr-general-x4v3.onnx
import sys, zipfile, pickle, collections, io
import numpy as np
import onnx
from onnx import helper, TensorProto, numpy_helper

src, dst = sys.argv[1], sys.argv[2]
zf = zipfile.ZipFile(src)
pkl = [n for n in zf.namelist() if n.endswith('data.pkl')][0]
prefix = pkl[: -len('data.pkl')]

def rebuild(storage, offset, size, stride, *rest):
    n = int(np.prod(size)) if len(size) else 1
    return np.array(storage[offset:offset + n]).reshape(size)

DT = {'FloatStorage': np.float32, 'HalfStorage': np.float16, 'DoubleStorage': np.float64, 'LongStorage': np.int64}
class U(pickle.Unpickler):
    def find_class(self, mod, name):
        if (mod, name) == ('collections', 'OrderedDict'): return collections.OrderedDict
        if (mod, name) == ('torch._utils', '_rebuild_tensor_v2'): return rebuild
        if mod == 'torch' and name in DT: return name
        raise pickle.UnpicklingError(f'blocked: {mod}.{name}')
    def persistent_load(self, pid):
        kind, stype, key, loc, numel = pid
        assert kind == 'storage'
        return np.frombuffer(zf.read(f'{prefix}data/{key}'), dtype=DT[stype])

obj = U(io.BytesIO(zf.read(pkl))).load()
sd = obj.get('params_ema') or obj.get('params') or obj
keys = list(sd.keys())
print('top keys:', list(obj.keys())[:4], '| tensors:', len(keys))
print(keys[:4], '...', keys[-3:])
conv_idx = sorted({int(k.split('.')[1]) for k in keys if k.endswith('.bias')})
prelu_idx = sorted({int(k.split('.')[1]) for k in keys if k.endswith('.weight')} - set(conv_idx))
print('convs', len(conv_idx), 'prelus', len(prelu_idx), 'first conv', sd['body.0.weight'].shape, 'last conv', sd[f'body.{conv_idx[-1]}.weight'].shape)

nodes, inits = [], []
cur = 'input'
last = conv_idx[-1]
for i in range(last + 1):
    if i in conv_idx:
        w, b = sd[f'body.{i}.weight'].astype(np.float32), sd[f'body.{i}.bias'].astype(np.float32)
        inits += [numpy_helper.from_array(w, f'w{i}'), numpy_helper.from_array(b, f'b{i}')]
        nodes.append(helper.make_node('Conv', [cur, f'w{i}', f'b{i}'], [f'c{i}'], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
        cur = f'c{i}'
    else:
        a = sd[f'body.{i}.weight'].astype(np.float32).reshape(-1, 1, 1)
        inits.append(numpy_helper.from_array(a, f'a{i}'))
        nodes.append(helper.make_node('PRelu', [cur, f'a{i}'], [f'p{i}']))
        cur = f'p{i}'
# PixelShuffle(4) == DepthToSpace(CRD), + nearest x4 of the input
nodes.append(helper.make_node('DepthToSpace', [cur], ['ps'], blocksize=4, mode='CRD'))
inits.append(numpy_helper.from_array(np.array([1, 1, 4, 4], dtype=np.float32), 'scales'))
nodes.append(helper.make_node('Resize', ['input', '', 'scales'], ['base'], mode='nearest', coordinate_transformation_mode='asymmetric', nearest_mode='floor'))
nodes.append(helper.make_node('Add', ['ps', 'base'], ['output']))
graph = helper.make_graph(
    nodes, 'realesr-general-x4v3',
    [helper.make_tensor_value_info('input', TensorProto.FLOAT, [1, 3, 'h', 'w'])],
    [helper.make_tensor_value_info('output', TensorProto.FLOAT, [1, 3, 'H', 'W'])],
    inits,
)
model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)], producer_name='smoothie-studio')
model.ir_version = 8
model.doc_string = 'Real-ESRGAN realesr-general-x4v3 (SRVGGNetCompact). BSD 3-Clause, (c) 2021 Xintao Wang. Converted from the official release weights.'
onnx.checker.check_model(model)
onnx.save(model, dst)
print('saved', dst)
