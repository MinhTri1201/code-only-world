#!/usr/bin/env python3
"""Render a fragment shader with real OpenGL on the CPU (Mesa llvmpipe).

For cloud sessions with no browser that can run WebGL: same GLSL, same
uniforms, a real GPU-style pipeline in software. Needs Xvfb (or any X
display) and `pip install moderngl pillow`. Driven by tools/glshot.mjs,
which sends one JSON job per line on stdin:
  {"frag": "...", "vert": "...", "w": 960, "h": 540, "uniforms": {...}, "out": "shots/x.png"}
"""
import json, re, sys, time
import moderngl
from PIL import Image

ctx = moderngl.create_standalone_context(require=330)
cache = {}

def to_desktop(src):
    # GLSL ES 3.00 -> GLSL 3.30 core: same language for what we use
    src = src.replace('#version 300 es', '#version 330 core')
    return re.sub(r'^\s*precision\s+\w+\s+\w+\s*;\s*$', '', src, flags=re.M)

for line in sys.stdin:
    job = json.loads(line)
    key = hash(job['frag'])
    try:
        if key not in cache:
            cache[key] = ctx.program(vertex_shader=to_desktop(job['vert']), fragment_shader=to_desktop(job['frag']))
        prog = cache[key]
    except Exception as e:
        print(json.dumps({'ok': False, 'error': str(e)}), flush=True)
        continue
    w, h = job['w'], job['h']
    for name, val in job['uniforms'].items():
        base = name.replace('[0]', '')
        if base not in prog:
            continue
        u = prog[base]
        if isinstance(val, list):
            if u.array_length > 1:
                n = len(val) // u.array_length
                u.value = [tuple(val[i * n:(i + 1) * n]) for i in range(u.array_length)]
            elif len(val) == 9:  # mat3, column major like WebGL
                u.write(json.dumps(val) and bytes(__import__('struct').pack('9f', *val)))
            else:
                u.value = tuple(val)
        else:
            u.value = val
    fbo = ctx.simple_framebuffer((w, h), components=4)
    fbo.use()
    vao = ctx.vertex_array(prog, [])
    t0 = time.time()
    vao.render(moderngl.TRIANGLES, vertices=3)
    data = fbo.read(components=3)
    dt = time.time() - t0
    Image.frombytes('RGB', (w, h), data).transpose(Image.FLIP_TOP_BOTTOM).save(job['out'])
    print(json.dumps({'ok': True, 'out': job['out'], 'seconds': round(dt, 1)}), flush=True)
    fbo.release()
