// Un singur apel de desen pentru firele de iarbă sau pentru toți fulgii/frunzele.
// Canvas 2D rămâne disponibil dacă browserul refuză WebGL sau pierde contextul.
const grassVertex = `#version 300 es
layout(location=0) in vec4 blade;
layout(location=1) in float phase;
uniform vec2 viewport;
uniform vec3 breeze;
out vec4 color;
out vec2 uv;
flat out int kind;
const vec4 colors[4] = vec4[4](
  vec4(.008,.114,.098,.67), vec4(.38,.62,.21,.49), vec4(.65,.84,.40,.55), vec4(.82,.92,.50,.46));
void main() {
  float side = float(gl_VertexID & 1);
  float level = float(gl_VertexID / 2) / 3.;
  uv = vec2(side, min(1.,level*3.));
  kind = gl_InstanceID == 0 ? 0 : 1;
  vec2 position = uv;
  color = colors[gl_InstanceID % 4];
  if (kind == 1) {
    float size = min(viewport.x/1120.,viewport.y/580.);
    float delay = (blade.x-breeze.y)*4. + .44*sin(6.283185*(blade.y+breeze.x*.16));
    float lean = blade.w + .2*sin(6.283185*(breeze.x*.49+phase)) + breeze.z*(1.35/(1.+delay*delay)+.28);
    float len = blade.z*size*inversesqrt(1.+.68*lean*lean);
    float width = size*(side*2.-1.)*(1.-level);
    position = blade.xy + vec2(width + lean*len*level*(.22+.78*level), -len*level)/viewport;
  }
  gl_Position = vec4(position*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
}`;

const grassFragment = `#version 300 es
precision highp float;
precision highp int;
in vec4 color;
in vec2 uv;
flat in int kind;
uniform vec3 breeze;
out vec4 pixel;
void main() {
  if (kind == 1) { pixel = color; return; }
  float light = sin(6.283185*(dot(uv,vec2(1.63,.08))+.25*cos(breeze.x*.262)+.06*sin(breeze.x*2.2)));
  pixel = light > 0. ? vec4(1.,.96,.57,light*.095) : vec4(0.,.098,.055,-light*.21);
}`;

const skyVertex = `#version 300 es
layout(location=0) in vec4 pose;
layout(location=1) in vec4 shape;
layout(location=2) in float opacity;
uniform vec2 viewport;
out vec2 uv;
out vec2 tex;
out float alpha;
flat out int kind;
void main() {
  uv = vec2(float(gl_VertexID & 1),float(gl_VertexID / 2));
  vec2 delta = (uv - .5) * pose.z;
  delta = mat2(shape.x,shape.z,0.,shape.y)*delta;
  float c=cos(pose.w), s=sin(pose.w);
  vec2 position = (pose.xy + mat2(c,s,-s,c)*delta)/viewport;
  gl_Position = vec4(position*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
  kind = int(shape.w);
  tex = (vec2(mod(shape.w,3.),floor(shape.w/3.))+mix(vec2(.003),vec2(.997),uv))/3.;
  alpha = opacity;
}`;

const skyFragment = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D atlas;
in vec2 uv;
in vec2 tex;
in float alpha;
flat in int kind;
out vec4 pixel;
void main() {
  if (kind >= 0) pixel = texture(atlas,tex);
  else {
    float edge = 1.-smoothstep(.38,.5,length(uv-.5));
    pixel = vec4(kind == -2 ? vec3(.07,.13,.22) : vec3(1.), edge);
  }
  pixel.a *= alpha;
}`;

function programFor(gl, lawn) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, lawn ? grassVertex : skyVertex],
                                [gl.FRAGMENT_SHADER, lawn ? grassFragment : skyFragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return program;
}

export function createWeatherGpu(target, blades, count, onLost) {
  if (!window.matchMedia('(any-pointer: coarse)').matches && !navigator.maxTouchPoints) return null;
  const canvas = document.createElement('canvas');
  const lawn = blades.length > 0;
  let gl;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true, antialias: lawn, depth: false, stencil: false, failIfMajorPerformanceCaveat: true,
    });
    if (!gl) return null;
    const program = programFor(gl, lawn);
    const viewport = gl.getUniformLocation(program, 'viewport');
    const breeze = gl.getUniformLocation(program, 'breeze');
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const data = new Float32Array(lawn ? (blades.length + 1) * 5 : count * 2 * 9);
    const stride = lawn ? 5 : 9;
    for (const [index, size] of (lawn ? [4, 1] : [4, 4, 1]).entries()) {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, index * 16);
      gl.vertexAttribDivisor(index, 1);
    }
    let uploaded, cursor = 0;
    if (lawn) {
      // Prima instanță acoperă tot ecranul cu lumina mișcătoare.
      blades.forEach((b, i) => data.set([b.x, b.y, b.length, b.lean, b.phase], (i + 1) * 5));
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
    canvas.className = target.className;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('webglcontextlost', onLost, { once: true });
    target.replaceWith(canvas);
    return {
      canvas,
      add(x, y, size, angle, scaleX, scaleY, skew, index, alpha) {
        data[cursor++] = x; data[cursor++] = y; data[cursor++] = size; data[cursor++] = angle;
        data[cursor++] = scaleX; data[cursor++] = scaleY; data[cursor++] = skew;
        data[cursor++] = index; data[cursor++] = alpha;
      },
      draw(time, wind, atlas) {
        const { width, height } = canvas;
        gl.viewport(0, 0, width, height);
        gl.uniform2f(viewport, width, height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (lawn) {
          gl.uniform3f(breeze, time, wind.front, wind.speed);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 8, blades.length + 1);
        } else if (atlas) {
          if (uploaded !== atlas) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
            gl.generateMipmap(gl.TEXTURE_2D);
            uploaded = atlas;
          }
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, cursor);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cursor / stride);
        }
        cursor = 0;
      },
      dispose() {
        canvas.removeEventListener('webglcontextlost', onLost);
        if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
      },
    };
  } catch (error) {
    console.warn('Efectele continuă pe Canvas 2D.', error);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
}
