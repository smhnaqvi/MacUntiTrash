// One static vertex buffer. Particle motion runs in the vertex shader.
export function particles(canvas: HTMLCanvasElement, scanning: { current: boolean }) {
  const gl = canvas.getContext("webgl", {
    powerPreference: "low-power",
    antialias: false,
  });
  if (!gl) return;
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  if (!program || !buffer) return;
  function attach(type: number, source: string) {
    if (!gl || !program) return;
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(
    gl.VERTEX_SHADER,
    `
 attribute vec4 seed;
 uniform vec4 state;
 uniform vec4 camera;
 varying vec3 tint;
 mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,s,-s,c);}
 void main(){
 float t=state.x, scan=state.z, size=state.w;
 float a=seed.x, r=seed.w, depth=seed.z;
 float lat=(seed.y-.5)*3.14159265;
 float y=sin(lat), w=cos(lat);
 float f=a*6.+1.4*sin(3.*a+t*.34)+.65*cos(5.*y+a*2.+t*.42);
 float lane=pow(.5+.5*cos(f),5.);
 float wave=sin(a*3.+t*.5+4.*y);
 float turn=a+5.1*y+.62*sin(4.5*y+t*.24)+.18*wave+t*.11;
 float radius=.975+.023*lane+.022*depth+.008*wave+.014*(r-.5);
 vec3 p=vec3(w*cos(turn),y,w*sin(turn))*radius;
 p.yz=rot(-.99+.16*sin(t*.31)+camera.y)*p.yz;
 p.xy=rot(1.65+camera.x+.13*cos(t*.27))*p.xy;
 float front=smoothstep(-.04,.8,p.z);
 float shine=pow(max(0.,cos(2.*a+2.*y+t*.4)),9.);
 vec3 blue=mix(vec3(.006,.055,.22),vec3(.016,.46,1.4),lane);
 blue=mix(blue,vec3(.85,.94,1.),shine*.78);
 float sparkle=pow(r,17.)*(.72+.28*sin(3.*t+seed.y*220.));
 tint=(blue*(.55+.8*depth)+sparkle*vec3(.42,.64,.88))*(.72+.68*front);
 float beam=exp(-92.*pow(abs(p.y-scan),2.));
 tint+=beam*vec3(.18,.75,1.);
 gl_Position=vec4(p.xy*.975,-p.z*.8,1.);
 gl_PointSize=size*(1.14+1.6*r+.68*lane+.78*beam)*(.8+.24*front);
 if(p.z<0.)gl_Position.x=3.;
 }`,
  );
  attach(
    gl.FRAGMENT_SHADER,
    `
 precision mediump float;
 varying vec3 tint;
 void main(){
 float d=distance(gl_PointCoord,vec2(.5));
 float opacity=(1.-smoothstep(.15,.5,d))*.84;
 gl_FragColor=vec4(tint*opacity,opacity*.61);
 }`,
  );
  const dispose = () => {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  };
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return;
  }
  gl.useProgram(program);
  const data = new Float32Array(420 * 172 * 4);
  let seed = 381,
    index = 0;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let strand = 0; strand < 420; strand++) {
    const a = (strand * 2 * Math.PI) / 420,
      offset = random(),
      depth = random();
    for (let j = 0; j < 172; j++) {
      data[index++] = a + (random() - 0.5) * 0.009;
      data[index++] = (j + offset + random() * 0.42) / 173;
      data[index++] = depth;
      data[index++] = random();
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "seed");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
  const state = gl.getUniformLocation(program, "state"),
    camera = gl.getUniformLocation(program, "camera");
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let speed = 0.25;
  const glass = canvas.parentElement!.parentElement!;
  let last = 0,
    time = 0,
    frame = 0,
    x = 0,
    y = 0,
    dx = 0,
    dy = 0;
  const schedule = () => {
    if (!document.hidden && !frame) frame = requestAnimationFrame(draw);
  };
  function draw(now: number) {
    frame = 0;
    if (!gl || document.hidden || gl.isContextLost()) return;
    const dt = last ? Math.min(0.06, (now - last) / 1000) : 0;
    const width = Math.round(canvas.clientWidth * Math.min(2.5, Math.max(1.7, devicePixelRatio)));
    if (!width) return;
    const resizeNeeded = width !== canvas.width || width !== canvas.height;
    if (!reduced.matches) {
      schedule();
      if (!resizeNeeded && last && now - last < 31) return;
      const target = scanning.current ? 1.05 : 0.25;
      speed += (target - speed) * (1 - Math.exp(-dt / 0.16));
      time += dt * speed;
    }
    // A backing-buffer resize clears WebGL. Always paint in the same frame.
    if (resizeNeeded) canvas.width = canvas.height = width;
    last = now;
    const ease = 1 - Math.exp(-dt / 0.34);
    x += (dx - x) * ease;
    y += (dy - y) * ease;
    if (reduced.matches) {
      x = y = dx = dy = 0;
      glass.style.removeProperty("--light");
    } else if (Math.abs(dx - x) > 0.0001) {
      glass.style.setProperty("--light", (43 + x * 43).toFixed(2) + "%");
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(state, time, 0, 3, canvas.width / 410);
    gl.uniform4f(
      camera,
      reduced.matches ? 0 : x,
      reduced.matches ? 0 : y,
      0,
      0,
    );
    gl.drawArrays(gl.POINTS, 0, data.length / 4);
  }
  const resize = new ResizeObserver(schedule);
  function visibility() {
    cancelAnimationFrame(frame);
    last = frame = 0;
    schedule();
  }
  resize.observe(canvas);
  function move(event: PointerEvent) {
    if (reduced.matches) return;
    const bounds = glass.getBoundingClientRect();
    const scale = 0.5;
    dx = ((event.clientX - bounds.left) / bounds.width - 0.5) * 0.44 * scale;
    dy = ((event.clientY - bounds.top) / bounds.height - 0.5) * 0.5 * scale;
  }
  function reset() {
    dx = dy = 0;
  }
  glass.addEventListener("pointermove", move);
  glass.addEventListener("pointerleave", reset);
  document.addEventListener("visibilitychange", visibility);
  reduced.addEventListener("change", schedule);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    glass.style.removeProperty("--light");
    glass.removeEventListener("pointermove", move);
    glass.removeEventListener("pointerleave", reset);
    document.removeEventListener("visibilitychange", visibility);
    reduced.removeEventListener("change", schedule);
    dispose();
  };
}
