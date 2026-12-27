/**
 * dsh-effort-slider — 浏览器端实现。
 *
 * 把官方模型菜单中的「推理等级 / Effort」下拉单选列表替换为
 * Codex / Claude Code 风格连续滑块 + 流光粒子动效（WebGL2）。
 * 面板配色恒定跟随官方主题（theme.getTheme().active.colorScheme），
 * 不另设外观选项——官方「外观」切浅色/深色时，本插件实时切换，
 * 避免两套外观设置的重复。
 * 面板配色取自 Harness 色板（浅/深两套），字体继承 Harness
 * （不设 font-family），与整体界面风格一致。
 *
 * 结构源自 @captain1275/dsh-client-ui-skin-aurora（npm 包声明 BSD-3-Clause；
 * 源码仓库 LICENSE 为 Apache-2.0，Copyright 2026 zhu1090093659 (linxin),
 * CAPTAIN1275）的 EffortPanel + useWebglFire（三pass 渲染管线），改造点：
 *   1. 渲染着色器改为「流光粒子」（流动光线流 + 行进粒子 + 拖尾 + 前沿光波）；
 *   2. 面板 CSS 重构为两套主题变量（浅色/深色），随官方主题切换；
 *   3. 去掉皮肤背景/视频/主题等无关部分。
 *
 * 数据流全部走官方 API 与服务（0.1.2 起 apiproxy 并入 api-gateway/remote 面）：
 *   - modelDirectories 服务（官方模型菜单同款目录）  读模型目录/当前档位
 *   - directory.select({provider,model,reasoningEffort})  写推理档位
 *   - sessions.list 快照                             当前会话 id
 *     · ≤0.1.5：快照自带 current 字段
 *     · 0.1.6-alpha.2 起（0.1.7-rc 线同样）：视图选择移出 sessions
 *       （"view selection remains outside the Controller"），改为「被主视图 retain
 *       的会话」=list.byId[*].retainedBy.mainView > 0，与官方 ui-layout /
 *       ui-workspace / ui-session / ui-settings-general 同款判定
 *   - theme 服务 + theme/change 事件                   面板配色实时跟随官方主题
 */
window.__ModuleLoader__.load({
	id: "dsh-effort-slider",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_dom_client = require("react-dom/client");
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region shaders
		/** Fullscreen triangle vertex shader. */
		const VERT = `#version 300 es
  layout(location=0) in vec2 a_pos;
  out vec2 v_uv;
  void main(){ v_uv=a_pos*0.5+0.5; gl_Position=vec4(a_pos,0.0,1.0); }
`;
		/**
		 * 流光粒子模拟着色器：沿轨道从左侧向滑块前沿流动的光线流（stream），
		 * 每格携带一个亮点粒子头 + 向左衰减的拖尾；前沿光波与核心辉光；
		 * 随机火花点缀；亮度随 u_slider 增强；上一帧 u_back 反馈形成拖影。
		 */
		const FRAG_SIM = `#version 300 es
  precision highp float;
  in vec2 v_uv; out vec4 fc;
  uniform float u_time, u_slider, u_elapsed;
  uniform sampler2D u_back;
  float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
  void main(){
    vec2 uv=v_uv;
    // 粒子网格：46x6（正方形格子，轨道宽高比 ~7.75:1）
    vec2 g=uv*vec2(46.0,6.0);
    vec2 id=floor(g);
    vec2 cf=fract(g);
    float h =hash(id);
    float h2=hash(id+vec2(57.0,19.0));
    vec2 ap=abs(cf-0.5);
    float cell=smoothstep(0.40,0.24,max(ap.x*0.88,ap.y));
    vec3 prev=texture(u_back,uv).rgb;
    float fade_mask=smoothstep(0.0,0.16,uv.x);
    vec3 decay=prev*0.87*fade_mask;
    float t=u_time;
    float intensity=smoothstep(0.0,0.15,u_slider)*mix(0.08,1.0,pow(u_slider,0.55));
    float es=mix(0.15,0.55,min(u_elapsed/1.2,1.0));
    float vy=abs(uv.y-0.5)*2.0;
    float vf=pow(max(1.0-vy*vy*0.55,0.0),0.8);
    // -- 档位色：HIGH=蓝 / MAX=紫；bright=浅一档（保色相，取代纯白）
    float k=smoothstep(0.50,0.92,u_slider);
    vec3 blue =vec3(0.20,0.55,1.00);
    vec3 purp =vec3(0.65,0.35,1.00);
    vec3 accent=mix(blue,purp,k);
    vec3 bright=mix(accent,vec3(1.0),0.10);
    // -- 流光 stream：右密左疏（pow 分布），粒子=浅一档色闪烁
    float spd=0.32+h*0.60;
    float loop=fract(t*spd*0.30+h*6.2831);
    float headX=u_slider*pow(loop,0.45);
    float dx=uv.x-headX;
    float beam =exp(-dx*dx*8.0);
    float trail=exp(-max(headX-uv.x,0.0)*2.2);
    float gate =step(headX,u_slider+0.02);
    float twk=0.6+0.4*sin(t*(4.0+h*5.0)+h*30.0);
    float stream=(beam*0.75+trail*0.30)*vf*gate*twk*intensity*es;
    // -- 火花粒子：从前沿向左漂移的两层亮点（浅一档色）
    float sp1=fract(t*(0.42+h2*0.22)+h2*7.0);
    float sX1=u_slider-sp1*(u_slider*0.9+0.1);
    float sY1=0.5+sin(sp1*11.0+h2*6.2831)*0.30;
    float spark1=smoothstep(0.032,0.0,abs(uv.x-sX1))
                *smoothstep(0.30,0.0,abs(uv.y-sY1))
                *(1.0-sp1)*(1.0-sp1)*es;
    float sp2=fract(t*(0.55+h*0.30)+h*3.0);
    float sX2=u_slider-sp2*(u_slider*0.95+0.05);
    float sY2=0.5+sin(sp2*9.0+h*4.0)*0.24;
    float spark2=smoothstep(0.025,0.0,abs(uv.x-sX2))
                *smoothstep(0.26,0.0,abs(uv.y-sY2))
                *(1.0-sp2)*(1.0-sp2)*es;
    float sparks=(spark1+spark2)*intensity;
    // -- 前沿：实色光带（accent，几乎不露底）+ 紧随其后的光池
    float frontD=u_slider-uv.x;
    float pulse=sin(t*5.0+h2*6.2831)*0.5+0.5;
    float frontBand=(1.0-smoothstep(0.0,0.075,frontD))*vf*(0.42+0.20*pulse)*intensity*es;
    float pool=exp(-max(frontD,0.0)*3.6)*vf*intensity*es*0.12;
    // -- 位置混色：右 1/5 纯实色；向右数 1/5~2/5 区间向左逐步增加浅色概率
    //    rel=0（前沿）→1（最左）；lightProb 在 rel≈0.18~0.42 从 0 升到 1
    float rel=clamp(frontD/max(u_slider,0.02),0.0,1.0);
    float lightProb=smoothstep(0.18,0.42,rel);
    float lp=clamp(lightProb*(0.55+0.75*twk),0.0,1.0);   // 闪烁时脉动（浅色替代实色）
    vec3 pcol=mix(accent,bright,lp);
    // -- 合成：前沿实色光带 + 按位置混色粒子 + 纯 accent 核心（中右半区无白）
    vec3 col=vec3(0.0);
    col+=frontBand*accent;
    col+=(stream+sparks)*pcol;
    col+=pool*accent;
    float core=exp(-pow((uv.x-u_slider)*18.0,2.0));
    col+=accent*core*0.50*(pulse*0.6+0.4)*intensity*es;
    // 软遮罩：格间保留 30% 亮度，配合模糊后连成连续光带（消除离散粒子的割裂感）
    col*=(0.30+0.70*cell);
    col*=fade_mask;
    // -- 保色相亮度压缩：叠加过亮时等比缩放（保持色调，杜绝 RGB 一起饱和发白）
    vec3 outC=decay+col;
    float mL=max(outC.r,max(outC.g,outC.b));
    if(mL>1.05) outC=outC*(1.05/mL);
    fc=vec4(outC,1.0);
  }
`;
		/** 9-tap Gaussian blur (glow pass). */
		const FRAG_BLUR = `#version 300 es
  precision highp float;
  in vec2 v_uv; out vec4 fc;
  uniform sampler2D u_tex;
  uniform vec2 u_dir, u_res;
  uniform float u_ext;
  vec3 s(vec2 uv){
    vec3 c=texture(u_tex,uv).rgb;
    return u_ext>0.5 && dot(c,vec3(0.2126,0.7152,0.0722))<0.22 ? vec3(0.0) : c;
  }
  void main(){
    vec2 o=u_dir*2.6/u_res;
    vec3 r=s(v_uv)*0.227027;
    r+=s(v_uv+o)*0.194595;    r+=s(v_uv-o)*0.194595;
    r+=s(v_uv+o*2.0)*0.121622;r+=s(v_uv-o*2.0)*0.121622;
    r+=s(v_uv+o*3.0)*0.054054;r+=s(v_uv-o*3.0)*0.054054;
    fc=vec4(r,1.0);
  }
`;
		/** Screen-space additive composite (scene + glow); alpha = glow luminance so the
		 *  canvas is transparent away from particles (the light theme blends normally).
		 *  Linear additive + hue-preserving soft clip: never saturates to white. */
		const FRAG_COMP = `#version 300 es
  precision highp float;
  in vec2 v_uv; out vec4 fc;
  uniform sampler2D u_scene, u_glow;
  void main(){
    vec3 s=texture(u_scene,v_uv).rgb;
    vec3 g=texture(u_glow,v_uv).rgb;
    vec3 c=(s+g*0.9)*0.82;
    float mL=max(c.r,max(c.g,c.b));
    c=c/(1.0+mL*0.30);
    mL=max(c.r,max(c.g,c.b));
    if(mL>1.0) c=c/mL;
    float lum=max(c.r,max(c.g,c.b));
    fc=vec4(c,clamp(lum*2.0,0.0,1.0));
  }
`;
		//#endregion
		//#region useWebglFire
		/**
		 * WebGL2 流光渲染循环（三pass：模拟 -> 双向模糊 -> 合成）。
		 * 滑块值与激活状态经 refs 读取，mount 时只启动一次循环；
		 * 滑块跟随用阻尼弹簧，前沿平滑推进。
		 * @param canvasRef - 轨道 canvas。
		 * @param getSlider - 返回当前滑块位置 0..1。
		 * @param getActive - 是否应持续渲染（面板打开）。
		 */
		function useWebglFire(canvasRef, getSlider, getActive) {
			const sliderRef = (0, react.useRef)(0);
			const activeRef = (0, react.useRef)(false);
			// 拖动中不重渲：帧循环每帧重新取一次目标值（getter 内部读 liveRef）。
			const sliderGetterRef = (0, react.useRef)(getSlider);
			sliderGetterRef.current = getSlider;
			const activeGetterRef = (0, react.useRef)(getActive);
			activeGetterRef.current = getActive;
			sliderRef.current = getSlider();
			activeRef.current = getActive();
			const ensureLoopRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				const canvas = canvasRef.current;
				if (canvas === null) {
					console.warn("[effort-slider] liuguang: canvas not found");
					return;
				}
				const gl = canvas.getContext("webgl2", {
					preserveDrawingBuffer: false,
					antialias: false
				});
				if (gl === null) {
					console.warn("[effort-slider] liuguang: webgl2 context unavailable (browser GPU/hardware acceleration off?)");
					return;
				}
				let rafId = null;
				let resizeObserver = null;
				let resizeDebounce;
				let loopRunning = false;
				let idleFrames = 0;
				let startTime = null;
				let springValue = .7;
				let springVelocity = 0;
				let lastSpringTime = 0;
				const MAX_IDLE = 180;
				const SPRING_STIFFNESS = 8;
				const SPRING_DAMP = .62;
				// prefers-reduced-motion：只渲染一帧静态流光，不启动持续动画循环。
				const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false;
				let simProg = null;
				let blurProg = null;
				let compProg = null;
				let vao = null;
				let vbo = null;
				let programsReady = false;
				let simA = null;
				let simB = null;
				let blurH = null;
				let blurV = null;
				const U = {};
				const onContextLost = (e) => e.preventDefault();
				const onContextRestored = () => {
					programsReady = false;
					compilePrograms();
					if (programsReady) {
						resize();
						if (sliderRef.current > 0) ensureLoop();
					}
				};
				function compileShader(type, src) {
					const sh = gl.createShader(type);
					if (sh === null) return null;
					gl.shaderSource(sh, src);
					gl.compileShader(sh);
					if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
						gl.deleteShader(sh);
						return null;
					}
					return sh;
				}
				function linkProgram(vsSrc, fsSrc) {
					const v = compileShader(gl.VERTEX_SHADER, vsSrc);
					const f = compileShader(gl.FRAGMENT_SHADER, fsSrc);
					if (v === null || f === null) return null;
					const p = gl.createProgram();
					if (p === null) return null;
					gl.attachShader(p, v);
					gl.attachShader(p, f);
					gl.bindAttribLocation(p, 0, "a_pos");
					gl.linkProgram(p);
					gl.deleteShader(v);
					gl.deleteShader(f);
					if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
					return p;
				}
				function compilePrograms() {
					simProg = linkProgram(VERT, FRAG_SIM);
					blurProg = linkProgram(VERT, FRAG_BLUR);
					compProg = linkProgram(VERT, FRAG_COMP);
					if (simProg === null || blurProg === null || compProg === null) return;
					vao = gl.createVertexArray();
					gl.bindVertexArray(vao);
					vbo = gl.createBuffer();
					gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
					gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
						-1,
						-1,
						1,
						-1,
						-1,
						1,
						-1,
						1,
						1,
						-1,
						1,
						1
					]), gl.STATIC_DRAW);
					gl.enableVertexAttribArray(0);
					gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
					U.simTime = gl.getUniformLocation(simProg, "u_time");
					U.simSlider = gl.getUniformLocation(simProg, "u_slider");
					U.simElapsed = gl.getUniformLocation(simProg, "u_elapsed");
					U.simBack = gl.getUniformLocation(simProg, "u_back");
					U.blurDir = gl.getUniformLocation(blurProg, "u_dir");
					U.blurExt = gl.getUniformLocation(blurProg, "u_ext");
					U.blurTex = gl.getUniformLocation(blurProg, "u_tex");
					U.blurRes = gl.getUniformLocation(blurProg, "u_res");
					U.compScene = gl.getUniformLocation(compProg, "u_scene");
					U.compGlow = gl.getUniformLocation(compProg, "u_glow");
					programsReady = true;
				}
				function makeFBO() {
					const fbo = gl.createFramebuffer();
					const tex = gl.createTexture();
					if (fbo === null || tex === null) return null;
					gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
					gl.bindTexture(gl.TEXTURE_2D, tex);
					gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, canvas.width, canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
					gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
					gl.clearColor(0, 0, 0, 1);
					gl.clear(gl.COLOR_BUFFER_BIT);
					return {
						fbo,
						tex
					};
				}
				function createFBOs() {
					simA = makeFBO();
					simB = makeFBO();
					blurH = makeFBO();
					blurV = makeFBO();
				}
				function destroyFBO(entry) {
					if (entry === null) return;
					gl.deleteFramebuffer(entry.fbo);
					gl.deleteTexture(entry.tex);
				}
				function destroyFBOs() {
					destroyFBO(simA);
					simA = null;
					destroyFBO(simB);
					simB = null;
					destroyFBO(blurH);
					blurH = null;
					destroyFBO(blurV);
					blurV = null;
				}
				function destroyPrograms() {
					if (simProg !== null) gl.deleteProgram(simProg);
					if (blurProg !== null) gl.deleteProgram(blurProg);
					if (compProg !== null) gl.deleteProgram(compProg);
					if (vao !== null) gl.deleteVertexArray(vao);
					if (vbo !== null) gl.deleteBuffer(vbo);
					simProg = blurProg = compProg = null;
					vao = null;
					vbo = null;
					programsReady = false;
				}
				function resize() {
					const rect = canvas.getBoundingClientRect();
					const w = rect.width || canvas.clientWidth || 132;
					const h = rect.height || canvas.clientHeight || 30;
					if (!w || !h) return;
					const dpr = window.devicePixelRatio || 1;
					canvas.width = Math.round(w * dpr);
					canvas.height = Math.round(h * dpr);
					destroyFBOs();
					createFBOs();
				}
				function ensureLoop() {
					if (simA === null || simB === null) {
						resize();
						if (simA === null || simB === null) return;
					}
					if (loopRunning) {
						idleFrames = 0;
						return;
					}
					// prefers-reduced-motion：渲染一帧静态流光（弹簧直接贴合目标），不启动循环。
					if (reducedMotion) {
						loopRunning = true;
						startTime = performance.now();
						lastSpringTime = performance.now();
						sliderRef.current = sliderGetterRef.current();
						springValue = sliderRef.current;
						springVelocity = 0;
						gl.bindFramebuffer(gl.FRAMEBUFFER, simA.fbo);
						gl.clear(gl.COLOR_BUFFER_BIT);
						gl.bindFramebuffer(gl.FRAMEBUFFER, simB.fbo);
						gl.clear(gl.COLOR_BUFFER_BIT);
						renderFrame(performance.now());
						loopRunning = false;
						rafId = null;
						return;
					}
					loopRunning = true;
					idleFrames = 0;
					startTime = performance.now();
					lastSpringTime = performance.now();
					springValue = sliderRef.current;
					springVelocity = 0;
					gl.bindFramebuffer(gl.FRAMEBUFFER, simA.fbo);
					gl.clear(gl.COLOR_BUFFER_BIT);
					gl.bindFramebuffer(gl.FRAMEBUFFER, simB.fbo);
					gl.clear(gl.COLOR_BUFFER_BIT);
					rafId = requestAnimationFrame(render);
				}
				ensureLoopRef.current = ensureLoop;
				function renderFrame(t) {
					const now = performance.now();
					// 帧循环每帧刷新目标值：拖动中不靠 React 重渲也能跟手。
					sliderRef.current = sliderGetterRef.current();
					activeRef.current = activeGetterRef.current();
					const dt = Math.min((now - lastSpringTime) / 1e3, .05);
					lastSpringTime = now;
					const target = sliderRef.current;
					// 双向阻尼弹簧：拖动回退时前沿也平滑跟随，不再瞬跳（消除割裂感）。
					const diff = target - springValue;
					if (Math.abs(diff) > 0.0005) {
						const force = diff * SPRING_STIFFNESS;
						springVelocity += force * dt;
						springVelocity *= 1 - SPRING_DAMP * dt * 6;
						springValue += springVelocity * dt;
						if ((diff > 0 && springValue >= target) || (diff < 0 && springValue <= target)) {
							springValue = target;
							springVelocity = 0;
						}
					}
					// 空闲判定：目标为 0 且不活跃时，等弹簧衰减到稳定（尾光自然消散）再停循环；
					// 若弹簧仍在运动（拖回 Off 的尾迹），继续渲染直至收敛。
					const settled = Math.abs(springValue) < 0.001 && Math.abs(springVelocity) < 0.001;
					if (sliderRef.current <= 0 && !activeRef.current && settled) {
						if (++idleFrames > MAX_IDLE) {
							loopRunning = false;
							rafId = null;
							return;
						}
						return;
					}
					idleFrames = 0;
					const elapsed = startTime !== null ? (now - startTime) / 1e3 : 0;
					gl.viewport(0, 0, canvas.width, canvas.height);
					if (simB !== null && simProg !== null && blurProg !== null && compProg !== null && blurH !== null && blurV !== null && simA !== null) {
						gl.bindFramebuffer(gl.FRAMEBUFFER, simB.fbo);
						gl.useProgram(simProg);
						gl.uniform1f(U.simTime, t * .001);
						gl.uniform1f(U.simSlider, springValue);
						gl.uniform1f(U.simElapsed, elapsed);
						gl.activeTexture(gl.TEXTURE0);
						gl.bindTexture(gl.TEXTURE_2D, simA.tex);
						gl.uniform1i(U.simBack, 0);
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						gl.useProgram(blurProg);
						gl.uniform2f(U.blurRes, canvas.width, canvas.height);
						gl.bindFramebuffer(gl.FRAMEBUFFER, blurH.fbo);
						gl.uniform2f(U.blurDir, 1, 0);
						gl.uniform1f(U.blurExt, 1);
						gl.bindTexture(gl.TEXTURE_2D, simB.tex);
						gl.uniform1i(U.blurTex, 0);
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						gl.bindFramebuffer(gl.FRAMEBUFFER, blurV.fbo);
						gl.uniform2f(U.blurDir, 0, 1);
						gl.uniform1f(U.blurExt, 0);
						gl.bindTexture(gl.TEXTURE_2D, blurH.tex);
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						gl.bindFramebuffer(gl.FRAMEBUFFER, null);
						gl.useProgram(compProg);
						gl.activeTexture(gl.TEXTURE0);
						gl.bindTexture(gl.TEXTURE_2D, simB.tex);
						gl.uniform1i(U.compScene, 0);
						gl.activeTexture(gl.TEXTURE1);
						gl.bindTexture(gl.TEXTURE_2D, blurV.tex);
						gl.uniform1i(U.compGlow, 1);
						gl.drawArrays(gl.TRIANGLES, 0, 6);
						const tmp = simA;
						simA = simB;
						simB = tmp;
					}
				}
				function render(t) {
					renderFrame(t);
					if (loopRunning) rafId = requestAnimationFrame(render);
				}
				canvas.addEventListener("webglcontextlost", onContextLost);
				canvas.addEventListener("webglcontextrestored", onContextRestored);
				compilePrograms();
				if (programsReady) {
					resizeObserver = new ResizeObserver(() => {
						window.clearTimeout(resizeDebounce);
						resizeDebounce = window.setTimeout(resize, 80);
					});
					resizeObserver.observe(canvas);
					resize();
					if (sliderRef.current > 0) ensureLoop();
					else console.warn("[effort-slider] liuguang: skipped start, slider=0");
				} else console.warn("[effort-slider] liuguang: shader/program compile failed");
				return () => {
					if (rafId !== null) cancelAnimationFrame(rafId);
					resizeObserver?.disconnect();
					window.clearTimeout(resizeDebounce);
					loopRunning = false;
					destroyFBOs();
					destroyPrograms();
					canvas.removeEventListener("webglcontextlost", onContextLost);
					canvas.removeEventListener("webglcontextrestored", onContextRestored);
					ensureLoopRef.current = null;
				};
			}, [canvasRef]);
			(0, react.useEffect)(() => {
				if (sliderRef.current > 0) ensureLoopRef.current?.();
			});
			// 拖动中不重渲时，靠 onInput 直接唤醒帧循环（例如从 OFF 开始拖的第一下）。
			return () => ensureLoopRef.current?.();
		}
		//#endregion
		//#region useMaxPixelField
		/**
		 * 像素场（移植自 dsh-client-ui-effort-slider v0.4.5，MIT）：
		 * 首个像素档（官方 4 档下为 Low）及以上档位时轨道变成动画像素场——
		 * 扫过式显现 + 流动闪烁；Low = 绿色，High = 蓝色（色板按 lowBlend 平滑过渡），
		 * MAX = 紫色（色板按 blend 平滑过渡）；
		 * 覆盖区右缘始终跟随滑块 thumb（右侧保持干净）。
		 * 渲染逻辑一致，仅色板与覆盖范围不同。
		 * 离开时清空画布。Canvas 2D 渲染：网格预计算一次，每帧只做
		 * 时间相关运算；尊重 prefers-reduced-motion（静态帧，不启动循环）。
		 * @param canvasRef - 轨道内像素画布（.fgSaaq_pixel）。
		 * @param getMax - 返回当前是否处于像素档（Low / High / MAX）。
		 * @param getBlend - 返回 High→MAX 连续过渡系数 0..1（0 = 蓝色，1 = 紫色）。
		 * @param getThemeMode - 返回当前外观模式（深色时 off 侧改暗锚点）。
		 * @param getThumb - 返回滑块位置 0..100（像素覆盖区右缘）。
		 * @param getLowBlend - 返回 Low→High 连续过渡系数 0..1（0 = 绿色，1 = 蓝色）。
		 */
		// 像素场色板：MAX = 紫色（整条轨道）；High = 蓝色；Low = 绿色（左半轨道）。
		// 绿色版深端锚点 #2EA86C，11 级 tone 按蓝/紫同款衰减曲线
		// 平滑过渡到浅端：色相恒定 ~150°，饱和度 70% → 24% 递减。
		const PURPLE_PALETTE = {
			left: [210, 206, 214],
			tones: [
				[150, 96, 205], [150, 96, 205], [156, 118, 200], [156, 118, 200],
				[166, 140, 206], [166, 140, 206], [166, 140, 206],
				[170, 154, 206], [170, 154, 206], [182, 168, 206], [194, 182, 206]
			],
			highlight: [196, 182, 222],
			peak: [212, 198, 234],
			rClamp: [140, 196],
			gClamp: [104, 168],
			bClamp: [182, 216],
			boost: 1
		};
		const BLUE_PALETTE = {
			left: [212, 218, 226],
			tones: [
				[72, 126, 238], [72, 126, 238], [86, 138, 240], [86, 138, 240],
				[104, 152, 242], [104, 152, 242], [104, 152, 242],
				[124, 166, 243], [124, 166, 243], [146, 182, 244], [172, 200, 246]
			],
			highlight: [198, 216, 250],
			peak: [222, 232, 252],
			rClamp: [62, 190],
			gClamp: [134, 196],
			bClamp: [215, 255],
			boost: 1
		};
		/** Low 档色板（官方新增档位后 low 成为首个像素档）：绿色系，
		 *  11 级 tone 按蓝/紫同款衰减曲线从深翡翠绿平滑过渡到浅端。 */
		const GREEN_PALETTE = {
			left: [214, 224, 212],
			tones: [
				[46, 168, 108], [46, 168, 108], [64, 178, 122], [64, 178, 122],
				[88, 188, 138], [88, 188, 138], [88, 188, 138],
				[116, 198, 154], [116, 198, 154], [150, 210, 174], [184, 220, 194]
			],
			highlight: [204, 234, 214],
			peak: [226, 244, 232],
			rClamp: [40, 180],
			gClamp: [150, 224],
			bClamp: [100, 210],
			boost: 1
		};
		/** 深色主题的 off 侧锚点：暗绿灰 / 暗蓝灰 / 暗紫灰（浅色主题的灰白左端在深色下改暗）。 */
		const DARK_GREEN_LEFT = [22, 38, 28];
		const DARK_BLUE_LEFT = [26, 24, 44];
		const DARK_PURPLE_LEFT = [24, 19, 40];
		function useMaxPixelField(canvasRef, getMax, getBlend, getThemeMode, getThumb, getLowBlend) {
			const maxRef = (0, react.useRef)(false);
			maxRef.current = getMax();
			/** Low→High 连续过渡系数：0=绿色，1=蓝色（与 High→MAX 蓝→紫同构）。 */
			const lowBlendRef = (0, react.useRef)(1);
			lowBlendRef.current = getLowBlend ? getLowBlend() : 1;
			/** High→MAX 连续过渡系数：0=蓝色，1=紫色（色板插值，与覆盖范围无关）。 */
			const blendRef = (0, react.useRef)(1);
			blendRef.current = getBlend ? getBlend() : 1;
			/** 当前外观模式（dark 时像素场 off 侧改暗锚点）。 */
			const themeModeRef = (0, react.useRef)("light");
			themeModeRef.current = getThemeMode ? getThemeMode() : "light";
			/** 滑块位置 0..100：像素覆盖区右缘跟随 thumb，右侧始终干净。 */
			const thumbRef = (0, react.useRef)(0);
			thumbRef.current = getThumb ? getThumb() : 0;
			// 拖动中不重渲：每帧从 getter 重新取值（getter 内部读 liveRef）。
			const gettersRef = (0, react.useRef)(null);
			gettersRef.current = { getMax, getBlend, getThemeMode, getThumb, getLowBlend };
			const prevMaxRef = (0, react.useRef)(false);
			const startedAtRef = (0, react.useRef)(0);
			const gridRef = (0, react.useRef)([]);
			const cellRef = (0, react.useRef)(6);
			const cellYRef = (0, react.useRef)(6);
			/** 理想边长（未按画布尺寸缩放），用于按比例换算格子间隙。 */
			const cellBaseRef = (0, react.useRef)(6);
			/** 上次建网格用的主题：两套主题几何不同（见 buildGrid），切换时需重建。 */
			const gridThemeRef = (0, react.useRef)("");
			const gapRef = (0, react.useRef)(1.1);
			const stateRef = (0, react.useRef)({
				ctx: null,
				width: 0,
				height: 0,
				ratio: 1,
				rafId: null,
				loopRunning: false,
				lastFrame: 0,
				reduced: false
			});
			const startLoopRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				const canvas = canvasRef.current;
				if (canvas === null) {
					console.warn("[effort-slider] max-pixel: canvas not found");
					return;
				}
				const ctx = canvas.getContext("2d");
				if (ctx === null) {
					console.warn("[effort-slider] max-pixel: 2d context unavailable");
					return;
				}
				const state = stateRef.current;
				state.ctx = ctx;
				state.reduced = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false;
				const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
				const smoothstep = (e0, e1, v) => {
					const x = clamp((v - e0) / (e1 - e0), 0, 1);
					return x * x * (3 - 2 * x);
				};
				const mix = (a, b, t) => a + (b - a) * t;
				const mixColor = (from, to, amount) => `rgb(${Math.round(mix(from[0], to[0], amount))} ${Math.round(mix(from[1], to[1], amount))} ${Math.round(mix(from[2], to[2], amount))})`;
				/** 网格预计算：位置、哈希、场梯度——每帧只做时间相关运算。
				 *  方形格子铺满全轨（与 MAX 同款），1/2 带只取左半列，粒子形状不变。 */
				function buildGrid() {
					const width = state.width;
					const height = state.height;
					const cell = width < 280 ? 5 : 6;
					const gap = 1.1;
					const columns = Math.ceil(width / cell);
					// 网格几何**按主题分开**：两套轨道底色对「格子是否精确铺满」的敏感度相反。
					//
					// · 浅色（轨道底为浅灰白）：格子必须**精确铺满**——边长 = 画布尺寸 / 格数。
					//   实测改用整数边长后，53 列累积错位把覆盖率从 66.11% 压到 60.15%
					//   （每格实心宽 4.068 → 3.9），整片像素场被「冲淡」，肉眼可见。
					//   这套几何与 1.3.2 备份版逐项一致（覆盖率 / 有效墨水量 / 格边长）。
					//
					// · 深色（轨道底接近黑）：露 1px 不显；但小数边长会让格子边界落在非整数
					//   像素上、合成出颗粒感（逐格随机调色的 MAX 档最明显）。
					//   故用整数理想边长 + 只排完整行 + 垂直居中。
					const dark = themeModeRef.current === "dark";
					let rows;
					let cellX;
					let cellY;
					let offsetY;
					if (dark) {
						rows = Math.max(1, Math.floor(height / cell));
						cellX = cell;
						cellY = cell;
						offsetY = Math.max(0, (height - rows * cellY) * 0.5);
					} else {
						// 行数用 round（与 1.3.2 备份版一致）：ceil 会多排一整行
						// （h=32 时 7 行 vs 6 行，+17% 格子数），且 cellY = h/7 ≈ 4.57 的
						// 小数行高让每格四边都走抗锯齿，每帧光栅化明显变重（用户实测卡顿）。
						// round 在 h=32 时回到 6 行、行高 5.33，浓淡不受影响
						// （覆盖率只取决于格距/理想边长比，与行数无关）。
						rows = Math.max(1, Math.round(height / cell));
						cellX = width / columns;
						cellY = height / rows;
						offsetY = 0;
					}
					gridThemeRef.current = dark ? "dark" : "light";
					const cells = [];
					for (let row = 0; row < rows; row += 1) {
						for (let column = 0; column < columns; column += 1) {
							const x = column * cellX;
							const y = offsetY + row * cellY;
							const nX = (x + cellX * 0.5) / width;
							cells.push({
								x, y, row, column, nX,
								base: Math.abs(Math.sin(column * 12.9898 + row * 78.233) * 43758.5453) % 1,
								tempo: Math.abs(Math.sin(column * 7.13 + row * 19.41) * 19341.731) % 1,
								phase: Math.abs(Math.sin(column * 31.17 + row * 11.93) * 28437.123) % 1,
								chroma: Math.abs(Math.sin(column * 9.47 + row * 67.13) * 15823.917) % 1,
								purple: smoothstep(0.1, 0.88, nX),
								intensity: smoothstep(0.04, 0.38, nX),
								depth: smoothstep(0.35, 0.95, nX)
							});
						}
					}
					gridRef.current = cells;
					cellRef.current = cellX;
					cellYRef.current = cellY;
					cellBaseRef.current = cell;
					gapRef.current = gap;
				}
				function resize() {
					const rect = canvas.getBoundingClientRect();
					const w = rect.width || canvas.clientWidth || 280;
					const h = rect.height || canvas.clientHeight || 32;
					if (!w || !h) return;
					const ratio = Math.min(window.devicePixelRatio || 1, 2);
					canvas.width = Math.round(w * ratio);
					canvas.height = Math.round(h * ratio);
					canvas.style.width = `${w}px`;
					canvas.style.height = `${h}px`;
					state.width = w;
					state.height = h;
					state.ratio = ratio;
					buildGrid();
					draw(Date.now());
				}
				/** 一帧像素场绘制（时间相关运算）。非 MAX 时清空画布。 */
				function draw(time) {
					if (state.ctx === null || !canvas.width || !canvas.height) return;
					const { ctx } = state;
					const ratio = state.ratio;
					const width = state.width;
					const height = state.height;
					// 拖动中不重渲：每帧刷新一次连续参数，像素场右缘/色板才能跟手。
					const getters = gettersRef.current;
					if (getters !== null) {
						maxRef.current = getters.getMax ? getters.getMax() : false;
						blendRef.current = getters.getBlend ? getters.getBlend() : 1;
						lowBlendRef.current = getters.getLowBlend ? getters.getLowBlend() : 1;
						themeModeRef.current = getters.getThemeMode ? getters.getThemeMode() : "light";
						thumbRef.current = getters.getThumb ? getters.getThumb() : 0;
					}
					ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
					ctx.clearRect(0, 0, width, height);
					// 主题切换会改变网格几何（浅色精确铺满 / 深色整数边长），需重建。
					if (gridThemeRef.current !== themeModeRef.current) buildGrid();
					if (!maxRef.current) return;
					const blend = blendRef.current;
					const lowBlend = lowBlendRef.current;
					// 覆盖区右缘跟随 thumb：Off→High、High→MAX 全程右侧干净，
					// 像素前沿始终贴着滑块末端（不再固定左半轨）。
					const maskFrac = clamp(thumbRef.current / 100, 0, 1);
					const reveal = state.reduced ? 1 : smoothstep(0, 1, (time - startedAtRef.current) / 1000);
					// 显现带锚定在覆盖区右缘（滑块拇指处）向左扫：
					// High 打开即见；MAX（maskFrac=1）时与原来一致（从轨道右缘向左扫）。
					const frontier = maskFrac * (1 - reveal);
					const bandIn = 0.1 * maskFrac;
					const bandOut = 0.07 * maskFrac;
					const cells = gridRef.current;
					const cell = cellRef.current;
					const cellY = cellYRef.current;
					// 格子间隙连续：High 0.2px（近无缝、极淡像素感）→ MAX 1.1px。
					// 格距按「实际边长 / 理想边长」缩放（与 1.3.2 备份版一致）：
					// 浅色下 cellX 是小数（如 264/53 = 4.981），若不缩放，格距占格宽的比例
					// 会偏大、格子变小，整片像素场覆盖率从 66.1% 掉到 60.2%（肉眼偏淡）。
					// 深色下 cellX 是整数，cell/cellBase = 5/6，格距略收窄——与深色几何配套。
					const gap = 0.2 + (gapRef.current - 0.2) * blend;
					const cellBaseNow = cellBaseRef.current || cell;
					const gapX = gap * (cell / cellBaseNow);
					const gapY = gap * (cellY / cellBaseNow);
					// off 侧锚点随主题切换：深色主题用暗绿灰/暗蓝灰/暗紫灰，避免左端灰白。
					const darkTheme = themeModeRef.current === "dark";
					const elapsed = state.reduced ? 0 : Math.max(0, time - startedAtRef.current);
					// 色板两段式连续：Low→High 绿→蓝按 lowBlend、High→MAX 蓝→紫按 blend
					// 插值（含 tone 数组与 clamp 范围），与 High→MAX 过渡同构。
					const greenLeft = darkTheme ? DARK_GREEN_LEFT : GREEN_PALETTE.left;
					const blueLeft = darkTheme ? DARK_BLUE_LEFT : BLUE_PALETTE.left;
					const purpleLeft = darkTheme ? DARK_PURPLE_LEFT : PURPLE_PALETTE.left;
					const mixArr = (x, y, t) => [mix(x[0], y[0], t), mix(x[1], y[1], t), mix(x[2], y[2], t)];
					const mixPalette = (a, b, t) => ({
						left: mixArr(a.left, b.left, t),
						tones: a.tones.map((tone, i) => mixArr(tone, b.tones[i], t)),
						highlight: mixArr(a.highlight, b.highlight, t),
						peak: mixArr(a.peak, b.peak, t),
						rClamp: [mix(a.rClamp[0], b.rClamp[0], t), mix(a.rClamp[1], b.rClamp[1], t)],
						gClamp: [mix(a.gClamp[0], b.gClamp[0], t), mix(a.gClamp[1], b.gClamp[1], t)],
						bClamp: [mix(a.bClamp[0], b.bClamp[0], t), mix(a.bClamp[1], b.bClamp[1], t)],
						boost: mix(a.boost, b.boost, t)
					});
					const greenPal = { ...GREEN_PALETTE, left: greenLeft };
					const bluePal = { ...BLUE_PALETTE, left: blueLeft };
					const purplePal = { ...PURPLE_PALETTE, left: purpleLeft };
					// 先绿→蓝（low 段），再蓝→紫（high→max 段）。
					const pal = mixPalette(mixPalette(greenPal, bluePal, lowBlend), purplePal, blend);
					const leftColor = pal.left;
					const tones = pal.tones;
					const highlightColor = pal.highlight;
					const peakColor = pal.peak;
					const rClamp = pal.rClamp;
					const gClamp = pal.gClamp;
					const bClamp = pal.bClamp;
					const flowDuration = 4000;
					// 深色主题的「缝隙封底」在格子循环里逐格处理（见下方 cell 绘制）：
					// 不用全局垫层——那会盖住轨道本身，把浅色主题的观感也一起改掉。
					// prefers-reduced-motion：冻结所有时间参数，只呈现静态帧。
					const frozenTime = state.reduced ? 0 : Math.max(0, time - startedAtRef.current);
					const rawFlow = frozenTime / flowDuration;
					const flowCycle = Math.floor(rawFlow);
					const easedFlow = flowCycle + smoothstep(0, 1, rawFlow - flowCycle);
					ctx.save();
					ctx.beginPath();
					if (typeof ctx.roundRect === "function") ctx.roundRect(0, 0, width, height, 10);
					else ctx.rect(0, 0, width, height);
					ctx.clip();
					for (const c of cells) {
						const { x, y, row, nX, base, tempo, phase, chroma, purple, intensity, depth } = c;
						// 覆盖区只取 nX ≤ maskFrac 的方形格子（粒子形状不变，覆盖范围随 blend 平滑扩展）。
						if (maskFrac < 1 && nX > maskFrac) continue;
						const nLocal = nX / Math.max(maskFrac, 0.001);
						// 亮度随 MAX 过渡连续增强：High 平基线(1) → MAX 空间渐变(intensity)。
						const effIntensity = mix(1, intensity, blend);
						const revealAlpha = smoothstep(frontier - bandIn, frontier + bandOut, nX);
						if (revealAlpha <= 0.002) continue;
						const period = 500 + tempo * 1500;
						const localTime = elapsed + phase * period;
						const cycle = Math.floor(localTime / period);
						const cycleProgress = (localTime % period) / period;
						const cycleHash = Math.abs(Math.sin(c.column * 17.17 + row * 41.73 + cycle * 13.11) * 24634.6345) % 1;
						const widthHash = Math.abs(Math.sin(c.column * 5.37 + row * 29.11 + cycle * 7.43) * 17391.443) % 1;
						const pulseCenter = 0.2 + cycleHash * 0.55;
						const pulseWidth = 0.09 + widthHash * 0.08;
						const pulseDistance = (cycleProgress - pulseCenter) / pulseWidth;
						const pulseEnvelope = Math.exp(-pulseDistance * pulseDistance * 1.45);
						const activeCycle = cycleHash > 0.12 ? 1 : 0.26;
						const irregularFlicker = pulseEnvelope * activeCycle;
						// 流动/波带沿用全轨坐标（与 MAX 同密度）。
						const flowCoordinate = (nX + easedFlow) * 9;
						const flowIndex = Math.floor(flowCoordinate);
						const flowProgress = smoothstep(0, 1, flowCoordinate - flowIndex);
						const flowHashA = Math.abs(Math.sin(flowIndex * 18.31 + row * 37.17) * 19283.173) % 1;
						const flowHashB = Math.abs(Math.sin((flowIndex + 1) * 18.31 + row * 37.17) * 19283.173) % 1;
						const clusterGate = smoothstep(0.46, 0.84, mix(flowHashA, flowHashB, flowProgress));
						const wavePhase = (nX + easedFlow + row * 0.06 + base * 0.02) * Math.PI * 2;
						const directionalWave = Math.pow(0.5 + 0.5 * Math.cos(wavePhase), 5);
						const directionalFlow = Math.max(clusterGate, directionalWave * 0.62);
						const flowingFlicker = Math.max(
							irregularFlicker * (0.48 + directionalFlow * 0.58),
							directionalFlow * (0.38 + base * 0.28)
						);
						let lightAmount = flowingFlicker;
						const revealGlow = reveal < 0.995
							? Math.exp(-((nX - frontier) ** 2) / 0.012) * (1 - smoothstep(0.7, 1, reveal))
							: 0;
						lightAmount = Math.max(lightAmount, revealGlow * (0.4 + base * 0.4));
						const peakHighlight = lightAmount > 0.4 && irregularFlicker > 0.16 && cycleHash > 0.26 && clusterGate > 0.04;
						const hottestHighlight = lightAmount > 0.68 && irregularFlicker > 0.3 && cycleHash > 0.48 && clusterGate > 0.12;
						const highlightAmount = peakHighlight
							? 0.97
							: clamp(lightAmount * (0.44 + cycleHash * 0.3), 0, 0.64);
						let color;
						// --- Low/High 光带模型：off 侧灰白 → 深 tone 渐变（70/30），闪烁只做亮度/高光调制。 ---
						const deepTone = tones[0];
						const bandPurple = clamp(nLocal / 0.70, 0, 1);
						const bandColor = [
							mix(leftColor[0], deepTone[0], bandPurple),
							mix(leftColor[1], deepTone[1], bandPurple),
							mix(leftColor[2], deepTone[2], bandPurple)
						];
						// --- MAX tone 漂移模型：全 tone 数组随时间/空间漂移。 ---
						const toneDrift =
							base * 0.28
							+ depth * 0.28
							+ cycleProgress * 0.38
							+ easedFlow * 0.18
							+ cycleHash * 0.2
							+ Math.sin(elapsed * 0.00135 + phase * Math.PI * 2) * 0.14;
						const tonePosition = (((toneDrift % 1) + 1) % 1) * tones.length;
						const toneIndex = Math.floor(tonePosition);
						const toneMix = tonePosition - toneIndex;
						const toneA = tones[toneIndex];
						const toneB = tones[(toneIndex + 1) % tones.length];
						const cellTone = [
							mix(toneA[0], toneB[0], toneMix),
							mix(toneA[1], toneB[1], toneMix),
							mix(toneA[2], toneB[2], toneMix)
						];
						const chromaNudge = (chroma - 0.5) * 10 + depth * 12;
						const variedPurple = [
							clamp(cellTone[0] + chromaNudge * 0.35 - depth * 8, rClamp[0], rClamp[1]),
							clamp(cellTone[1] - depth * 16 + (base - 0.5) * 8, gClamp[0], gClamp[1]),
							clamp(cellTone[2] + depth * 6 + (cycleHash - 0.5) * 6, bClamp[0], bClamp[1])
						];
						const maxColor = [
							mix(leftColor[0], variedPurple[0], purple),
							mix(leftColor[1], variedPurple[1], purple),
							mix(leftColor[2], variedPurple[2], purple)
						];
						// --- 连续过渡：High 光带 → MAX tone 场按 blend 交叉淡化。 ---
						const blendedColor = [
							mix(bandColor[0], maxColor[0], blend),
							mix(bandColor[1], maxColor[1], blend),
							mix(bandColor[2], maxColor[2], blend)
						];
						color = hottestHighlight
							? mixColor(blendedColor, peakColor, 0.95)
							: mixColor(blendedColor, highlightColor, highlightAmount);
						// 亮度基线连续：High 更平(0.82~0.90) → MAX 更宽(0.7~0.9)。
						const baseOpacity = mix(0.82 + base * 0.08, 0.7 + base * 0.2, blend);
						ctx.globalAlpha = (peakHighlight || hottestHighlight
							? revealAlpha * effIntensity
							: revealAlpha * effIntensity * clamp(baseOpacity + flowingFlicker * 0.12, 0, 1)) * pal.boost;
						ctx.fillStyle = color;
						// 与原版一致：整数边长 + 固定间隙填充 → 边界落在像素网格上、边缘锐利。
						// 不做任何「深色封底」：原版的丝滑感来自缝隙里透出轨道本身那条亮紫渐变，
						// 把缝隙涂暗反而会让格子被暗线隔成一颗颗珠子。
						ctx.fillRect(x + gapX * 0.5, y + gapY * 0.5, Math.max(1, cell - gapX), Math.max(1, cellY - gapY));
					}
					ctx.restore();
					ctx.globalAlpha = 1;
				}
				function ensureLoop() {
					if (state.loopRunning) return;
					if (!maxRef.current) return;
					// prefers-reduced-motion：只渲染一帧静态图，不启动动画循环。
					if (state.reduced) {
						try { draw(Date.now()); } catch (err) { console.warn("[effort-slider] max-pixel draw error:", err); }
						return;
					}
					state.loopRunning = true;
					state.lastFrame = 0;
					const step = (t) => {
						if (!state.loopRunning) return;
						if (!maxRef.current) {
							state.loopRunning = false;
							state.rafId = null;
							try { draw(Date.now()); } catch (err) { console.warn("[effort-slider] max-pixel draw error:", err); }
							return;
						}
						if (t - state.lastFrame >= 33) {
							state.lastFrame = t;
							try { draw(Date.now()); } catch (err) { console.warn("[effort-slider] max-pixel draw error:", err); }
						}
						state.rafId = requestAnimationFrame(step);
					};
					state.rafId = requestAnimationFrame(step);
				}
				startLoopRef.current = ensureLoop;
				let resizeObserver = null;
				let resizeDebounce;
				resizeObserver = new ResizeObserver(() => {
					window.clearTimeout(resizeDebounce);
					resizeDebounce = window.setTimeout(resize, 80);
				});
				resizeObserver.observe(canvas);
				resize();
				return () => {
					if (state.rafId !== null) cancelAnimationFrame(state.rafId);
					state.rafId = null;
					state.loopRunning = false;
					resizeObserver?.disconnect();
					window.clearTimeout(resizeDebounce);
					state.ctx = null;
				};
			}, [canvasRef]);
			// 每次渲染后：进入 MAX 时重置显现起点并启动循环。
			(0, react.useEffect)(() => {
				if (maxRef.current && !prevMaxRef.current) startedAtRef.current = Date.now();
				prevMaxRef.current = maxRef.current;
				if (maxRef.current) startLoopRef.current?.();
			});
		}
		//#endregion
		//#region css
		/**
		 * 面板样式：两套主题由 `.fgSaaq_panel[data-es-theme="dark"|"light"]` 上的
		 * `--es-*` 变量驱动。取值来自 Harness 深/浅色板（与皮肤中心同源），
		 * 字体不设 font-family，继承 Harness 全局字体。
		 * 深色主题：面板背景转深紫黑；轨道转深紫灰（比面板略亮一档，紫系
		 * 圆点/描边），流光切 screen 混合在深轨道上发光；滑块头为浅薰衣草渐变，
		 * 作为深轨道上的实体旋钮。
		 */
		const css = `.fgSaaq_panel{contain:layout style;user-select:none;z-index:10;pointer-events:auto;width:280px;position:absolute;top:0;left:0}
.fgSaaq_panel[data-es-theme="dark"]{--es-glow:linear-gradient(135deg,#a855f74d,#3b82f626,#a855f733);--es-inner-bg:linear-gradient(160deg,#0e0a16 0%,#140e20 50%,#0c0818 100%);--es-inner-border:#a855f71f;--es-inner-shadow:0 8px 32px #00000080,inset 0 1px #ffffff0a;--es-label-text:#8880a0;--es-status:#aaa0c0;--es-status-glow:#c084fc;--es-level-label:#6a6080;--es-level-label-active:#c084fc;--es-track-bg:linear-gradient(135deg,#1c1428,#110b1c);--es-track-border:#a855f72e;--es-dot:#a855f74d;--es-dot-active:#c084fc;--es-fire-blend:screen;--es-track-max:linear-gradient(90deg,#181228 0%,#201838 14%,#2e2056 30%,#402a7c 48%,#54389c 68%,#6c49b6 85%,#8f63cd 100%);--es-close-color:#8880a0;--es-close-hover-color:#e8e0f0;--es-close-hover-bg:#a855f729;--es-close-shadow-hover:0 1px 2px rgba(0,0,0,.45),0 2px 12px rgba(168,85,247,.30);--es-thumb-bg:linear-gradient(145deg,#f4eefb 0%,#dccfee 50%,#cbb8e6 100%);--es-thumb-ring:#a855f726;--es-thumb-active-ring:#a855f740;--es-point-light:radial-gradient(circle,#a855f733 0%,#a855f70f 30%,#a855f704 55%,#0000 70%);--es-empty:#6a6080}
.fgSaaq_panel[data-es-theme="light"]{--es-glow:linear-gradient(135deg,#7aa2ff40,#3b82f61f,#a855f72e);--es-inner-bg:linear-gradient(160deg,#fbfcff 0%,#f2f5ff 50%,#f7f4ff 100%);--es-inner-border:#8ca0ff40;--es-inner-shadow:0 8px 32px #1a234414,inset 0 1px #ffffff;--es-label-text:#5a6180;--es-status:#3a4157;--es-status-glow:#3b5bd8;--es-level-label:#8b92ad;--es-level-label-active:#3b5bd8;--es-track-bg:linear-gradient(135deg,#e6e8ec,#d5d8de);--es-track-border:#8b93a345;--es-dot:#3b5bd833;--es-dot-active:#3b5bd8;--es-fire-blend:normal;--es-track-max:linear-gradient(90deg,#eeebe9 0%,#e6e0ea 14%,#d8c9ec 30%,#c5a8e4 48%,#b08ddc 68%,#9d74d2 85%,#8f63cd 100%);--es-close-color:#5a6180;--es-close-hover-color:#232842;--es-close-hover-bg:#3b5bd829;--es-close-shadow-hover:0 1px 2px rgba(26,35,68,.08),0 4px 14px rgba(26,35,68,.18);--es-thumb-bg:linear-gradient(145deg,#ffffff 0%,#e8ecfa 50%,#d8def4 100%);--es-thumb-ring:#3b5bd826;--es-thumb-active-ring:#3b5bd840;--es-point-light:radial-gradient(circle,#7aa2ff30 0%,#7aa2ff0e 30%,#7aa2ff04 55%,#0000 70%);--es-empty:#8b92ad}
.fgSaaq_glow{opacity:.6;filter:blur(8px);z-index:0;pointer-events:none;background:var(--es-glow);border-radius:18px;position:absolute;inset:-3px}
.fgSaaq_inner{z-index:1;background:var(--es-inner-bg);border:1px solid var(--es-inner-border);border-radius:13px;padding:4px 4px 12px 10px;position:relative;box-shadow:var(--es-inner-shadow)}
.fgSaaq_head{justify-content:space-between;align-items:center;margin-bottom:2px;display:flex}
.fgSaaq_headLeft{align-items:baseline;gap:7px;font-size:14px;font-weight:500;display:inline-flex;overflow:hidden}
.fgSaaq_labelText{color:var(--es-label-text);letter-spacing:.03em;font-weight:600}
.fgSaaq_status{color:var(--es-status);text-transform:uppercase;will-change:transform,opacity,filter;vertical-align:middle;font-family:Cambria,"Times New Roman",Georgia,serif;font-style:italic;font-weight:700;font-synthesis:none;transition:color .4s cubic-bezier(.25,.46,.45,.94),text-shadow .4s cubic-bezier(.25,.46,.45,.94);display:inline-block;padding-right:1px;margin-right:-1px}
.fgSaaq_close{color:var(--es-close-color);cursor:pointer;background:transparent;border:0;border-radius:8px;justify-content:center;align-items:center;width:24px;height:24px;display:inline-flex;transition:color .15s ease-out,background-color .15s ease-out,box-shadow .18s ease-out,transform .15s ease-out}
.fgSaaq_close svg{width:12px;height:12px;display:block}
.fgSaaq_close:hover{color:var(--es-close-hover-color);background:var(--es-close-hover-bg);box-shadow:var(--es-close-shadow-hover)}
.fgSaaq_close:active{transform:scale(.94);box-shadow:none}
.fgSaaq_close:focus-visible{outline:2px solid color-mix(in srgb,currentColor 45%,transparent);outline-offset:1px}
.fgSaaq_levelLabels{height:15px;margin-bottom:4px;position:relative}
.fgSaaq_levelLabel{color:var(--es-level-label);letter-spacing:.04em;text-transform:uppercase;font-size:10px;font-weight:700;transition:color .15s;position:absolute;top:0;transform:translate(-50%)}
/* 档位色：按**档位语义**（off/low/high/max/…）取色，不按数组下标——
   某些 provider（例如 workbuddy 这类三方联动）只有三档「off/high/max」，
   若按下标取色，High 会错拿到「绿槽」、Max 错拿「蓝槽」，与档位含义不符。
   每个语义色只声明颜色变量（不用组合选择器——曾经因为类名拼接出错导致标签
   完全失去基础样式而崩过）：
     --es-lv        → 由 .fgSaaq_levelLabelActive 点亮档位标签
     --es-status-lv → 给头部状态文字用
   非激活档没有 Active 类，走基础色 --es-level-label；OFF 不挂语义色，天然无色。
   绿色只属于 low 档；只有 off/high/max 三档时，颜色序列自然是 中性 → 蓝 → 紫。 */
.fgSaaq_lvLow{--es-lv:#6fe0a4;--es-status-lv:#58bc8abf}
.fgSaaq_lvHigh{--es-lv:#9ecdf0;--es-status-lv:#82aac8bf}
.fgSaaq_lvMax{--es-lv:#d8b4fe;--es-status-lv:#c084fcf2}
/* OFF 档专用：只给**头部状态文字**上色（1.3.2 原版的玫粉 #c882a0bf）。
   档位标签不挂这个类——OFF 标签保持无色（回退基础色），与「只有当前档亮色」一致。 */
.fgSaaq_lvOff{--es-status-lv:#c882a0bf}
/* 激活档只变色、**不加辉光**（曾用 text-shadow 0 0 8px 做同色辉光，浅色白底下
   会把文字边缘晕开成「光晕」，用户反馈发虚；1.3.2 原版就是纯变色，边缘锐利）。
   放在档位色规则之后保证覆盖基础色；没有 --es-lv 的档位（OFF）自动回退基础色。 */
.fgSaaq_levelLabelActive{color:var(--es-lv,var(--es-level-label))}
/* 头部状态文字：挂了语义色就用它，否则回退主题默认色 */
.fgSaaq_status{color:var(--es-status-lv,var(--es-status))}
.fgSaaq_trackWrapper{isolation:isolate;background:var(--es-track-bg,#08050e);border:1px solid var(--es-track-border);border-radius:8px;height:32px;position:relative;overflow:hidden}
.fgSaaq_trackBg{z-index:0;background:var(--es-track-bg);position:absolute;inset:0}
.fgSaaq_dotsLayer{pointer-events:none;z-index:5;position:absolute;inset:0;transition:opacity .2s ease}
.fgSaaq_dot{background:var(--es-dot-neutral,#9aa2b555);border-radius:50%;width:4px;height:4px;position:absolute;top:50%;transform:translateY(-50%)}
.fgSaaq_dotActive{background:var(--es-dot-active);box-shadow:0 0 8px var(--es-dot-active)}
.fgSaaq_fire{pointer-events:none;mix-blend-mode:var(--es-fire-blend,screen);z-index:2;width:100%;height:100%;position:absolute;inset:0}
.fgSaaq_range{-webkit-appearance:none;appearance:none;cursor:pointer;z-index:5;background:0 0;outline:none;width:100%;height:100%;margin:0;padding:0;position:absolute;inset:0}
.fgSaaq_range::-webkit-slider-thumb{-webkit-appearance:none;cursor:grab;background:var(--es-thumb-bg);border:1px solid var(--es-thumb-ring);border-radius:8px;width:28px;height:28px;transition:box-shadow .5s cubic-bezier(.25,.46,.45,.94),transform .35s cubic-bezier(.34,1.56,.64,1);box-shadow:inset 0 1px #ffffff80}
.fgSaaq_range::-webkit-slider-thumb:active{cursor:grabbing;transform:scale(.92);border-color:var(--es-thumb-active-ring);box-shadow:inset 0 1px #ffffff80}
.fgSaaq_range::-moz-range-thumb{cursor:grab;background:var(--es-thumb-bg);border:1px solid var(--es-thumb-ring);border-radius:7px;width:26px;height:26px;box-shadow:inset 0 1px #ffffff80}
.fgSaaq_range::-moz-range-thumb:active{cursor:grabbing;transform:scale(.95)}
.fgSaaq_range::-moz-range-track{background:0 0;border:none;height:32px}
.fgSaaq_pointLight{pointer-events:none;z-index:3;opacity:0;background:var(--es-point-light);border-radius:50%;width:150px;height:150px;transition:opacity .25s cubic-bezier(.25,.46,.45,.94);position:absolute;transform:translate(-50%,-50%)}
.fgSaaq_pointLightOn{opacity:1}
.fgSaaq_emptyOverlay{color:var(--es-empty);letter-spacing:.02em;text-align:center;padding:10px 0 2px;font-size:13px;font-weight:600}
.fgSaaq_statusEnterActive{transition:all .4s cubic-bezier(.25,.46,.45,.94)}
.fgSaaq_statusEnterFrom{opacity:0;filter:blur(10px);transform:translateY(8px)}
/* MAX 像素场（移植自 dsh-client-ui-effort-slider v0.4.5，MIT） */
.fgSaaq_trackMax{pointer-events:none;z-index:1;opacity:0;transition:opacity .34s ease-in;position:absolute;inset:0;background:var(--es-track-max,linear-gradient(90deg,#eeebe9 0%,#e6e0ea 14%,#d8c9ec 30%,#c5a8e4 48%,#b08ddc 68%,#9d74d2 85%,#8f63cd 100%))}
.fgSaaq_trackMaxOn{opacity:1}
.fgSaaq_dotsHidden{opacity:0}
.fgSaaq_pixel{pointer-events:none;z-index:4;opacity:0;transition:opacity .2s ease;position:absolute;inset:0;width:100%;height:100%}
.fgSaaq_pixelOn{opacity:1}
.fgSaaq_statusMax{background:linear-gradient(90deg,#b39ad6,#9d86e0,#8bb0ff,#a88fe8,#b39ad6);background-size:200% auto;-webkit-background-clip:text;background-clip:text;color:transparent!important;text-shadow:none!important;animation:fgSaaqLevelFlow 3.2s linear infinite}
@keyframes fgSaaqLevelFlow{to{background-position:200% center}}
@media (prefers-reduced-motion: reduce){.fgSaaq_statusMax{animation:none}}`;
		const tagId = "dsh-effort-slider/effort.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-effort-slider";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var effort_module_css_default = {
			"close": "fgSaaq_close",
			"dot": "fgSaaq_dot",
			"dotActive": "fgSaaq_dotActive",
			"dotsLayer": "fgSaaq_dotsLayer",
			"emptyOverlay": "fgSaaq_emptyOverlay",
			"fire": "fgSaaq_fire",
			"glow": "fgSaaq_glow",
			"head": "fgSaaq_head",
			"headLeft": "fgSaaq_headLeft",
			"inner": "fgSaaq_inner",
			"labelText": "fgSaaq_labelText",
			"levelLabel": "fgSaaq_levelLabel",
			"levelLabelActive": "fgSaaq_levelLabelActive",
			"lvOff": "fgSaaq_lvOff",
			"lvLow": "fgSaaq_lvLow",
			"lvHigh": "fgSaaq_lvHigh",
			"lvMax": "fgSaaq_lvMax",
			"levelLabels": "fgSaaq_levelLabels",
			"panel": "fgSaaq_panel",
			"pointLight": "fgSaaq_pointLight",
			"pointLightOn": "fgSaaq_pointLightOn",
			"range": "fgSaaq_range",
			"status": "fgSaaq_status",
			"statusEnterActive": "fgSaaq_statusEnterActive",
			"statusEnterFrom": "fgSaaq_statusEnterFrom",
			"dotsHidden": "fgSaaq_dotsHidden",
			"pixel": "fgSaaq_pixel",
			"pixelOn": "fgSaaq_pixelOn",
			"statusMax": "fgSaaq_statusMax",
			"trackMax": "fgSaaq_trackMax",
			"trackMaxOn": "fgSaaq_trackMaxOn",
			"trackBg": "fgSaaq_trackBg",
			"trackWrapper": "fgSaaq_trackWrapper"
		};

		//#endregion

		//#region theme resolution
		/** 解析实际明暗模式：官方主题快照已将 system 解析为 dark/light。 */
		function resolveThemeMode(themeSnapshot) {
			return themeSnapshot?.active?.colorScheme === "dark" ? "dark" : "light";
		}
		//#endregion
		//#region level color mapping
		/**
		 * 档位 → 语义色名（`off` / `low` / `high` / `max`）。
		 *
		 * **按档位语义判定，不按数组下标**：不同 provider / 联动服务的档位数量不一样——
		 * 官方四档是 off/low/high/max，而三方（例如 workbuddy 这类联动）常是
		 * off/high/max 三档。若按下标取色（1=绿、2=蓝、3=紫），三档时 High 会变成绿色、
		 * Max 会变成蓝色，与档位含义不符（High 应为蓝、Max 应为紫）。
		 *
		 * 规则：首档 = off（无色）；末档 = max（紫）；名字像 low/min 的 = low（绿）；
		 * 其余中间档 = high（蓝）——三档场景下中间的 High 正好落到蓝色。
		 */
		function levelColorClass(entry, index, total) {
			if (index === 0) return "lvOff";
			if (index === total - 1) return "lvMax";
			const key = `${entry?.id ?? ""} ${entry?.name ?? ""}`.trim().toLowerCase();
			if (/(^|[^a-z])(low|min|minimal|light|quick|fast|eco|tiny)([^a-z]|$)/.test(key)) return "lvLow";
			if (/(^|[^a-z])(max|maximum|ultra|highest|extreme)([^a-z]|$)/.test(key)) return "lvMax";
			return "lvHigh";
		}
		//#endregion
		//#region current session resolution
		/**
		 * 解析当前主视图会话 id（面板与写回档位都必须挂在它上面）。
		 *
		 * 官方 0.1.6-alpha.2 起（0.1.7-rc 线同样）把「视图选择」移出 sessions 控制器：
		 * `sessions.list` 快照只剩 ids/byId/phase/...，旧的 `current` 字段被删除，当前会话
		 * 改为「被主视图 retain 的会话」——`list.byId[*].retainedBy.mainView > 0`
		 * （官方 ui-layout / ui-workspace / ui-session / ui-settings-general 同款判定）。
		 * 版本边界是实测的：0.1.2-rc.1 / 0.1.5-rc.3 的 lib 里有 `current: void 0`、
		 * 没有 `retainedBy`；0.1.6-alpha.2 / 0.1.7-rc.2 正好相反。
		 * 所以这里两代兼容：≤0.1.5 先读 `list.current`，取不到再回落到 mainView retain。
		 *
		 * 与官方 dsh-client-ui-session 的已知差异：官方 publishMain 对「仍被 retain 的旧 id」
		 * 带粘性，这里每次按官方列表顺序取第一个 mainView 行。replaceMain 里新 reference 先
		 * retain、旧的后 release，那一瞬两行都 >0，但整个过程同步，点击落不进这个窗口
		 * （只有上游新增第二个 mainView retain 源时才需要引入同样的粘性）。
		 *
		 * @param sessions - 官方 sessions 服务（ctx.get("sessions")）。
		 * @returns 当前会话 id，未就绪时 undefined。
		 */
		function currentSessionId(sessions) {
			const list = sessions?.list?.getSnapshot?.();
			if (list === void 0 || list === null) return void 0;
			// ≤0.1.5：快照直接带 current（当前会话 id）。
			if (typeof list.current === "string") return list.current;
			// 0.1.6-alpha.2 起：主视图 retain 的会话即当前会话。
			const byId = list.byId;
			if (byId === void 0 || byId === null) return void 0;
			for (const row of Object.values(byId)) if ((row?.retainedBy?.mainView ?? 0) > 0) return row.id;
			return void 0;
		}
		//#endregion
		//#region EffortPanel
		/** 面板宽度（必须与 CSS `.panel` 宽度一致）。 */
		const PANEL_W = 280;
		/** 0..1 夹取 + smoothstep：与像素场/流光同一套缓动。 */
		const clamp01 = (value) => Math.min(1, Math.max(0, value));
		const smooth01 = (value) => value * value * (3 - 2 * value);
		/** 浏览器用 rAF；无头测试环境没有 rAF 时退回 setTimeout。 */
		const raf = (callback) => typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : setTimeout(callback, 16);
		const caf = (id) => typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(id) : clearTimeout(id);
		// 拖动刻度点：滑块离点这么远（轨道百分比）就开始从灰渐变到档位色；
		// 语义色用饱和档位色（4px 小点在浅底上会被稀释，所以比标签色深一档）。
		const DOT_REVEAL = 55;
		const DOT_NEUTRAL = [154, 162, 181];
		const DOT_LV = {
			lvLow: [40, 190, 120],
			lvHigh: [58, 128, 238],
			lvMax: [168, 85, 247]
		};
		/**
		 * 每次面板打开时接入当前会话的模型目录（官方 modelDirectories 同款 store,就绪/失败即渲）。
		 *
		 * 官方会在 `llm/adapters-updated`、`settings/document-updated`、`credentials/*-updated`、
		 * `connection/reset` 时刷新目录（catalog.invalidate → 目录快照短暂变 loading/idle）。
		 * 这些刷新与「现在能不能用」无关，所以这里保留最近一次成功的数据继续渲染：
		 * 否则拖到一半来一次后台刷新，滑块就会被 disabled 并显示「加载中」，拖动被打断。
		 * 只有「从未成功加载过」才显示加载中。
		 */
		function useDirectory(dir) {
			const snapshot = (0, react.useSyncExternalStore)((fn) => dir === null ? () => {} : dir.store.subscribe(fn), () => dir === null ? void 0 : dir.store.getSnapshot());
			(0, react.useEffect)(() => {
				// dir 可能为 null（directoryFor 抛出后的兜底）；load() 是 async 方法，
				// 断言失败只会 reject，交给 catch 即可。
				dir?.load().catch(() => {});
			}, [dir]);
			/** 最近一次带数据的快照：刷新/重载期间继续用它，拖动不被打断。 */
			const lastGoodRef = (0, react.useRef)(null);
			if (dir === null) return {
				directory: null,
				error: "Сессия ещё не готова, не удалось загрузить каталог моделей"
			};
			const hasData = snapshot !== void 0 && snapshot.current !== null && (snapshot.groups?.length ?? 0) > 0;
			// selecting = 档位写入中,目录数据仍有效,保持面板可用（否则拖动中会误显「加载中」）。
			if (snapshot.status === "ready" || snapshot.status === "selecting") {
				if (hasData) lastGoodRef.current = snapshot;
				return {
					directory: snapshot,
					error: void 0
				};
			}
			// 从未成功加载过：失败/加载中都如实展示。
			if (lastGoodRef.current === null) return {
				directory: null,
				error: snapshot.status === "error" ? snapshot.error ?? "Не удалось загрузить каталог моделей" : void 0
			};
			// 已有旧数据：刷新中优先用新快照（它带着最新的当前档位），没有新数据就沿用旧快照。
			return {
				directory: hasData ? snapshot : lastGoodRef.current,
				error: void 0
			};
		}
		/**
		 * Codex 风格推理等级滑块卡片。
		 * @param props - 会话 id + 模型目录服务 + 外观模式 + 关闭回调。
		 */
		function EffortPanel(props) {
			const { sessionId, modelDirectories, themeMode, onClose } = props;
			// 官方 directoryFor 对未知会话（解析不到会话 scope/binding）直接抛出；
			// 兜底成 null，交给 useDirectory 显示错误，而不是让 React 卸载整棵面板。
			let dir = null;
			try {
				dir = modelDirectories.directoryFor(sessionId);
			} catch (error) {
				console.warn("[effort-slider] model directory unavailable:", error);
			}
			const { directory, error: directoryError } = useDirectory(dir);
			const [dragging, setDragging] = (0, react.useState)(false);
			/** null = 目录未就绪/未初始化；就绪后立刻为当前档位（避免打开瞬间先渲染 0 档的蓝色帧）。 */
			const [rawValue, setRawValue] = (0, react.useState)(null);
			const disabled = directory === null;
			const rawCurrent = directory?.current ?? null;
			const fallback = directory !== null && directory.groups.length > 0 && directory.groups[0].models.length > 0 ? {
				provider: directory.groups[0].id,
				model: directory.groups[0].models[0].id
			} : null;
			const current = rawCurrent ?? fallback;
			const model = (current === null ? void 0 : directory?.groups.find((entry) => entry.id === current.provider))?.models.find((entry) => entry.id === current?.model);
			const efforts = model?.reasoning?.efforts ?? [];
			const usable = !disabled && current !== null && efforts.length >= 2;
			const currentEffortId = current?.reasoningEffort ?? model?.reasoning?.defaultEffort;
			const rawIndex = currentEffortId === void 0 ? -1 : efforts.findIndex((level) => level.id === currentEffortId);
			const step100 = efforts.length > 1 ? 100 / (efforts.length - 1) : 100;
			const initialRaw = usable && rawIndex >= 0 ? rawIndex * step100 : 0;
			// 外部同步键：只在「会话/模型/档位 id/档位数」真的变了才把滑块拉回目录值。
			// 不能依赖 directory 对象本身——松手写档位会触发目录 store 刷新，
			// 刷新的一瞬可能仍带着旧档位；若此时重同步，滑块会先跳回旧档再跳新档（闪现）。
			const syncKey = current === null ? "" : `${current.provider}|${current.model}|${currentEffortId ?? ""}|${rawIndex}|${efforts.length}`;
			/** 原生 range 不受控：拖动期间由浏览器持有连续值，React 只保存档位/吸附值。 */
			const inputRef = (0, react.useRef)(null);
			/** 拖动中的连续值 0..100：rAF 直接读它更新画面，不触发 React 重渲。 */
			const liveRef = (0, react.useRef)(initialRaw);
			const draggingRef = (0, react.useRef)(false);
			const visualRafRef = (0, react.useRef)(null);
			// 依赖 syncKey（不是 directory）：目录后台刷新/写档位回执不应把拖动结果冲掉。
			(0, react.useLayoutEffect)(() => {
				if (directory !== null && !draggingRef.current) {
					liveRef.current = initialRaw;
					displayIndexRef.current = Math.round(initialRaw / step100);
					setRawValue(initialRaw);
					if (inputRef.current !== null) inputRef.current.value = String(initialRaw);
				}
			}, [syncKey]);
			const displayIndex = usable ? Math.round((rawValue ?? 0) / step100) : 0;
			// 拖动中连续 input 可能快于 React 重渲：用 ref 记住已上报的档位，
			// 避免旧闭包里 displayIndex 过期导致重复 setState / 漏判跨档。
			const displayIndexRef = (0, react.useRef)(displayIndex);
			displayIndexRef.current = displayIndex;
			const level = efforts[displayIndex];
			/** 头部状态文字的档位色类（按档位语义取色，与档位标签同一套规则）。 */
			const statusColorKey = level === void 0 ? "" : levelColorClass(level, displayIndex, efforts.length);
			/** 每颗刻度点自己的语义色类（lvOff 的点保持中性）。 */
			const dotClasses = efforts.map((entry, dotIndex) => levelColorClass(entry, dotIndex, efforts.length));
			const dotRefs = (0, react.useRef)([]);
			/**
			 * 刻度点在某滑块值下的样式：
			 *   · 只显示滑块右侧（含 3% 容差，藏掉贴着 thumb 的那颗脏点）的点；
			 *   · 越靠近越从中性灰渐变到该档语义色，反向拖回对称渐隐；
			 *   · OFF（v=0）例外：全部点以中性色显示，强调档位数量。
			 */
			const dotStyleAt = (dotIndex, value) => {
				const dotPos = dotIndex / Math.max(efforts.length - 1, 1) * 100;
				const v = Math.min(100, Math.max(0, value));
				const offShowAll = v === 0;
				const rightOfThumb = v <= dotPos - 3;
				const visible = offShowAll || rightOfThumb;
				const colorCls = dotClasses[dotIndex];
				const hasLv = colorCls !== "lvOff";
				if (!visible || offShowAll || !hasLv) return { visible, background: "", boxShadow: "" };
				const t = clamp01(1 - (dotPos - v) / DOT_REVEAL);
				const ease = smooth01(t);
				const lv = DOT_LV[colorCls] ?? DOT_NEUTRAL;
				const c = DOT_NEUTRAL.map((n, i) => Math.round(n + (lv[i] - n) * ease));
				const color = `rgb(${c[0]} ${c[1]} ${c[2]} / ${Math.round(55 + ease * 45)}%)`;
				return { visible, background: color, boxShadow: `0 0 ${2 + t * 3}px ${color}` };
			};
			const slider100 = usable && rawValue !== null ? rawValue : 0;
			// 连续值：拖动中取 liveRef（不受 React 状态更新频率限制），否则取状态值。
			const visual100 = dragging ? liveRef.current : slider100;
			// 首个像素档位：官方 4 档（off/low/high/max）下为 Low（index 1），
			// 3 档（off/high/max）下为 High——Off 档(index 0)永不走像素场。
			const pixelStart = Math.max(efforts.length - 3, 1);
			// Off/低档 → High 连续过渡：在 High 前一档与 High 之间，流光→像素场交叉淡化。
			const fireEndPos = (pixelStart - 1) * step100;
			const pixelStartPos = pixelStart * step100;
			// High → MAX 连续过渡：色板蓝→紫、粒子风格（光带→tone 漂移）按
			// smoothstep 平滑插值；覆盖区右缘由像素场内部跟随 thumb。
			const highPos = (efforts.length - 2) * step100;
			const maxPos = (efforts.length - 1) * step100;
			// Low → High 连续过渡：色板绿→蓝、粒子风格沿用 High 光带模型，
			// 按 smoothstep 平滑插值（与 High→MAX 蓝→紫过渡同构）。
			const lowPos = pixelStart * step100;
			/**
			 * 滑块值 → 全部连续视觉参数。拖动时每帧用 liveRef 调它（不重渲），
			 * 渲染时再用同一个函数算初始样式，保证两条路径完全一致。
			 */
			const visualState = (value) => {
				const v = Math.min(100, Math.max(0, value));
				return {
					v,
					// Off（v=0）时流光输入为 0：着色器 intensity=0，不再产生新光。
					slider01: usable && v > 0 ? .15 + v / 100 * .85 : 0,
					pixelBlend: smooth01(clamp01(pixelStartPos > fireEndPos ? (v - fireEndPos) / (pixelStartPos - fireEndPos) : 0)),
					pixelActive: smooth01(clamp01(pixelStartPos > fireEndPos ? (v - fireEndPos) / (pixelStartPos - fireEndPos) : 0)) > 0,
					maxBlend: smooth01(clamp01(maxPos > highPos ? (v - highPos) / (maxPos - highPos) : 0)),
					lowBlend: smooth01(clamp01(highPos > lowPos ? (v - lowPos) / (highPos - lowPos) : 1)),
					maskP: Math.max(v - 1.5, 0),
					maskFade: Math.min(v + 1.5, 100),
					pointX: 22 + v / 100 * (PANEL_W - 44)
				};
			};
			const visual = visualState(visual100);
			const fireRef = (0, react.useRef)(null);
			// getter 内部读 liveRef：拖动中不重渲也能让流光跟随。
			const kickFire = useWebglFire(fireRef, () => visualState(liveRef.current).slider01, () => visualState(liveRef.current).slider01 > 0);
			// High 及以上档位：像素场接管轨道。流光(WebGL)与像素场在进入 High 的
			// 边界处按连续滑块值交叉淡化（pixelBlend），避免硬切换。
			const pixelRef = (0, react.useRef)(null);
			const trackMaxRef = (0, react.useRef)(null);
			const dotsLayerRef = (0, react.useRef)(null);
			const pointLightRef = (0, react.useRef)(null);
			const isMax = usable && efforts.length > 0 && displayIndex === efforts.length - 1;
			useMaxPixelField(pixelRef, () => visualState(liveRef.current).pixelActive, () => visualState(liveRef.current).maxBlend, () => themeMode, () => liveRef.current, () => visualState(liveRef.current).lowBlend);
			// 流光与像素场交叉淡化：pixelBlend 0→1 时流光淡出、像素场淡入。
			const fireStyle = visual.v > 0 ? {
				maskImage: `linear-gradient(to right, black 0%, black ${visual.maskP}%, transparent ${visual.maskFade}%)`,
				WebkitMaskImage: `linear-gradient(to right, black 0%, black ${visual.maskP}%, transparent ${visual.maskFade}%)`,
				opacity: 1 - visual.pixelBlend
			} : { opacity: 0 };
			const pointLightStyle = {
				left: 0,
				top: "76px",
				// 只向左延伸：光池右缘贴在 thumb 左缘，右侧始终干净（左侧效果不变）。
				transform: `translate3d(${visual.pointX}px, 0, 0) translate(-100%, -50%)`,
				opacity: dragging && !visual.pixelActive ? 1 : 0
			};
			/**
			 * 写档位到会话。拖动过程中不写 host：每个 input 事件写一次 host 会触发
			 * 上游整页重渲/测量（0.2.x 页面上尤其重），也是高刷屏拖动掉帧的主因。
			 * 现在只在松手 commit 时落地：
			 *   - 同档位去重：pointerup + blur 不会连写两次；
			 *   - 在途合并：同一时刻只允许 1 个写在途，其间变化只留最新值，
			 *     落地后再补发（避免重叠写入与上游 generation 抖动）。
			 */
			const usableRef = (0, react.useRef)(usable);
			usableRef.current = usable;
			const effortsRef = (0, react.useRef)(efforts);
			effortsRef.current = efforts;
			const currentRef = (0, react.useRef)(current);
			currentRef.current = current;
			const dirRef = (0, react.useRef)(dir);
			dirRef.current = dir;
			const inflightRef = (0, react.useRef)(false);
			const pendingRef = (0, react.useRef)(void 0);
			const lastSentRef = (0, react.useRef)(void 0);
			const flushEffort = () => {
				if (inflightRef.current) return;
				const index = pendingRef.current;
				if (index === void 0) return;
				const effort = effortsRef.current[index];
				const selection = currentRef.current;
				const target = dirRef.current;
				if (effort === void 0 || selection === null || target === null) {
					pendingRef.current = void 0;
					return;
				}
				// 与上一次已发的档位相同 → 无需再写（pointerup + blur 也不会连写）。
				if (lastSentRef.current === effort.id) {
					pendingRef.current = void 0;
					return;
				}
				pendingRef.current = void 0;
				lastSentRef.current = effort.id;
				inflightRef.current = true;
				const done = () => {
					inflightRef.current = false;
					// 在途期间又松手换了档：落地后立刻补发，不再被时间窗扣住。
					if (pendingRef.current !== void 0) flushEffort();
				};
				Promise.resolve(target.select({
					provider: selection.provider,
					model: selection.model,
					reasoningEffort: effort.id
				})).catch(() => {
					// 写入失败：允许稍后重试同一档位。
					lastSentRef.current = void 0;
				}).then(done, done);
			};
			/** 请求把第 index 档写入会话（只由松手/键盘提交触发）。 */
			const requestWrite = (index) => {
				if (!usableRef.current || currentRef.current === null) return;
				pendingRef.current = index;
				flushEffort();
			};
			/** 把连续视觉参数直接写进 DOM：拖动中每帧调用，不经过 React。 */
			const applyVisual = (value) => {
				const next = visualState(value);
				const fire = fireRef.current;
				if (fire !== null) {
					if (next.v > 0) {
						const mask = `linear-gradient(to right, black 0%, black ${next.maskP}%, transparent ${next.maskFade}%)`;
						fire.style.maskImage = mask;
						fire.style.webkitMaskImage = mask;
						fire.style.opacity = String(1 - next.pixelBlend);
					} else {
						fire.style.opacity = "0";
					}
				}
				if (pixelRef.current !== null) pixelRef.current.style.opacity = String(next.pixelBlend);
				if (trackMaxRef.current !== null) trackMaxRef.current.style.clipPath = `inset(0 ${100 - next.v}% 0 0)`;
				if (dotsLayerRef.current !== null) {
					dotsLayerRef.current.style.opacity = draggingRef.current || next.v === 0 ? "1" : "0";
					for (let dotIndex = 0; dotIndex < efforts.length; dotIndex += 1) {
						const dot = dotRefs.current[dotIndex];
						if (dot === void 0 || dot === null) continue;
						const look = dotStyleAt(dotIndex, next.v);
						dot.style.opacity = look.visible ? "1" : "0";
						dot.style.background = look.background;
						dot.style.boxShadow = look.boxShadow;
					}
				}
				if (pointLightRef.current !== null) pointLightRef.current.style.transform = `translate3d(${next.pointX}px, 0, 0) translate(-100%, -50%)`;
			};
			const scheduleVisual = () => {
				if (visualRafRef.current !== null) return;
				visualRafRef.current = raf(() => {
					visualRafRef.current = null;
					applyVisual(liveRef.current);
				});
			};
			const onInput = (event) => {
				if (!usable) return;
				const v = Number(event.target.value);
				liveRef.current = v;
				// 只在跨档位时更新 React 状态（状态字/标签/画布启停）；连续视觉交给 rAF。
				const idx = Math.round(v / step100);
				if (idx !== displayIndexRef.current) {
					displayIndexRef.current = idx;
					setRawValue(idx * step100);
				}
				if (v > 0) kickFire();
				scheduleVisual();
			};
			const onPointerDown = (event) => {
				draggingRef.current = true;
				if (event !== void 0 && event.target !== void 0) liveRef.current = Number(event.target.value);
				setDragging(true);
				// 按下即让点层淡入（不等第一个 input），拖到 High/MAX 像素场时也可见。
				applyVisual(liveRef.current);
			};
			/** 松手/失焦/键盘结束时吸附到最近档位并强制落地一次。
			 *  pointerup 与 blur 都可能触发本函数（拖动松手 → pointerup，
			 *  随后焦点转移 → blur）；UI 吸附幂等可重复执行，后端写入按
			 *  档位 id 去重，所以同档位不会连写两次。 */
			const commit = (event) => {
				if (!usable) return;
				const v = Number(event.target.value);
				const idx = Math.round(v / step100);
				const snapped = idx * step100;
				liveRef.current = snapped;
				draggingRef.current = false;
				displayIndexRef.current = idx;
				if (visualRafRef.current !== null) {
					caf(visualRafRef.current);
					visualRafRef.current = null;
				}
				if (inputRef.current !== null) inputRef.current.value = String(snapped);
				applyVisual(snapped);
				// 吸附（幂等）：即使被去重跳过也保证滑块停在档位刻度。
				setRawValue(snapped);
				setDragging(false);
				requestWrite(idx);
			};
			(0, react.useEffect)(() => () => {
				if (visualRafRef.current !== null) {
					caf(visualRafRef.current);
					visualRafRef.current = null;
				}
			}, []);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: effort_module_css_default.panel,
				"data-effort-panel": "true",
				"data-es-theme": themeMode,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { className: effort_module_css_default.glow }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: effort_module_css_default.inner,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: effort_module_css_default.head,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: effort_module_css_default.headLeft,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: effort_module_css_default.labelText,
									children: "Глубина рассуждений"
								}), usable && level !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: `${effort_module_css_default.status}${effort_module_css_default[statusColorKey] ? ` ${effort_module_css_default[statusColorKey]}` : ""}${isMax ? ` ${effort_module_css_default.statusMax}` : ""}`,
									children: level.name
								}, level.id) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: effort_module_css_default.status,
									children: "—"
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: effort_module_css_default.close,
								onClick: onClose,
								"aria-label": "Закрыть",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
									viewBox: "0 0 12 12",
									fill: "none",
									stroke: "currentColor",
									strokeWidth: "1.5",
									strokeLinecap: "round",
									"aria-hidden": "true",
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M2.5 2.5l7 7M9.5 2.5l-7 7" })
								})
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: effort_module_css_default.levelLabels,
							children: efforts.map((entry, labelIndex) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: `${effort_module_css_default.levelLabel}${(() => {
									// 标签侧过滤掉 lvOff：OFF 标签保持无色（lvOff 只给头部状态文字用）。
									const colorCls = levelColorClass(entry, labelIndex, efforts.length);
									const clsKey = colorCls === "lvOff" ? "" : colorCls;
									return effort_module_css_default[clsKey] ? ` ${effort_module_css_default[clsKey]}` : "";
								})()}${labelIndex === displayIndex ? ` ${effort_module_css_default.levelLabelActive}` : ""}`,
								style: { left: `${10 + labelIndex / Math.max(efforts.length - 1, 1) * 80}%` },
								children: labelIndex === 0 ? "OFF" : labelIndex === efforts.length - 1 ? "MAX" : entry.name
							}, entry.id))
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: effort_module_css_default.trackWrapper,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { className: effort_module_css_default.trackBg }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									ref: trackMaxRef,
									className: `${effort_module_css_default.trackMax}${isMax ? ` ${effort_module_css_default.trackMaxOn}` : ""}`,
									// MAX 渐变底始终按 thumb 位置裁剪（不依赖 isMax）：
									// 拖动中提前判定为 MAX、以及 isMax 翻 false 的淡出过程中，
									// thumb 右侧都不会出现整轨渐变带。
									style: { clipPath: `inset(0 ${100 - visual.v}% 0 0)` }
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									ref: dotsLayerRef,
									className: effort_module_css_default.dotsLayer,
									// 拖动中显示；松手后只有 OFF 保留（强调档位数量），其他档淡出。
									style: { opacity: dragging || visual.v === 0 ? 1 : 0 },
									children: efforts.map((_, dotIndex) => {
										const look = dotStyleAt(dotIndex, visual.v);
										return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											ref: (el) => {
												dotRefs.current[dotIndex] = el;
											},
											className: effort_module_css_default.dot,
											style: {
												left: `${10 + dotIndex / Math.max(efforts.length - 1, 1) * 80}%`,
												opacity: look.visible ? 1 : 0,
												...(look.background ? { background: look.background, boxShadow: look.boxShadow } : null)
											}
										}, dotIndex);
									})
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("canvas", {
									ref: fireRef,
									className: effort_module_css_default.fire,
									style: fireStyle
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("canvas", {
									ref: pixelRef,
									className: effort_module_css_default.pixel,
									style: { opacity: visual.pixelBlend }
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									ref: pointLightRef,
									className: effort_module_css_default.pointLight,
									style: pointLightStyle
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									ref: inputRef,
									type: "range",
									min: 0,
									max: 100,
									step: 1,
									// 不受控：拖动期间由原生 range 持有连续值，React 只在打开/外部切换/松手时写回。
									defaultValue: usable ? initialRaw : 0,
									disabled: !usable,
									"aria-label": "Уровень рассуждения",
									"aria-valuetext": level !== void 0 ? level.name : "",
									className: effort_module_css_default.range,
									onInput,
									onPointerDown,
									onPointerUp: commit,
									onPointerLeave: () => {
										if (!draggingRef.current) setDragging(false);
									},
									onKeyUp: commit,
									onBlur: commit
								})
							]
						}),
						!usable && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: effort_module_css_default.emptyOverlay,
							children: disabled ? directoryError !== void 0 ? `Не удалось загрузить каталог моделей: ${directoryError}` : "Загрузка каталога моделей…" : "У текущей модели один уровень рассуждения"
						})
					]
				})]
			});
		}
		//#endregion

		//#region apply
		/**
		 * 需要的客户端服务：sessions（当前会话 id）、theme（跟随官方主题配色）、
		 * modelDirectories（官方模型菜单同款目录,读档位列表/写推理档位）。
		 * 面板配色恒定跟随官方外观，不再自持外观设置（避免重复设置）。
		 */
		const inject = ["sessions", "theme", "modelDirectories"];
		/**
		 * 挂载浮动滑块面板；面板配色恒定跟随官方主题（theme.getTheme().active.colorScheme），
		 * 并在官方外观切换（theme/change）时实时重渲。
		 * @param ctx - 宿主上下文（effect 生命周期负责回收）。
		 */
		function apply(ctx) {
			ctx.effect(() => {
				document.body.dataset.dshEffortSlider = "";
				return () => {
					delete document.body.dataset.dshEffortSlider;
				};
			}, "dsh-effort-slider: body scope");
			const theme = ctx.get("theme");
			/** 面板配色 = 官方主题解析后的明暗（system 已被官方解析为 dark/light）。 */
			const currentThemeMode = () => resolveThemeMode(theme.getTheme());
			// -- 浮动滑块面板（拦截「推理等级」行）
			const host = document.createElement("div");
			host.dataset.effortSliderHost = "";
			host.style.cssText = "position: fixed; z-index: 10000; top: 0; left: 0; width: 0; height: 0; pointer-events: none;";
			document.body.appendChild(host);
			let root = null;
			const hidePanel = () => {
				root?.unmount();
				root = null;
			};
			const showPanel = (sessionId, anchor) => {
				const rect = anchor.getBoundingClientRect();
				const PANEL_H = 150;
				const left = Math.max(8, Math.min(rect.right - PANEL_W, window.innerWidth - PANEL_W - 8));
				const top = window.innerHeight - rect.bottom >= 166 ? rect.bottom + 8 : Math.max(8, rect.top - PANEL_H - 8);
				host.style.left = `${left}px`;
				host.style.top = `${top}px`;
				if (root === null) root = (0, react_dom_client.createRoot)(host);
				root.render((0, react.createElement)(EffortPanel, {
					sessionId,
					modelDirectories: ctx.get("modelDirectories"),
					themeMode: currentThemeMode(),
					onClose: hidePanel
				}));
			};
			// 官方外观切换时实时重渲染面板配色。
			const refreshTheme = () => {
				if (root !== null) {
					const currentSession = currentSessionId(ctx.get("sessions"));
					if (currentSession !== void 0) {
						root.render((0, react.createElement)(EffortPanel, {
							sessionId: currentSession,
							modelDirectories: ctx.get("modelDirectories"),
							themeMode: currentThemeMode(),
							onClose: hidePanel
						}));
					}
				}
			};
			const offThemeEvent = ctx.on("theme/change", refreshTheme);
			const onDocClick = (event) => {
				const target = event.target;
				if (host.contains(target)) return;
				const row = target.closest?.("button[role=\"menuitem\"]");
				if (row instanceof HTMLElement) {
					// 优先读结构化的行标签（官方 cellLabel），兜底读整行文本；
					// 关键词覆盖当前界面语言：中文「推理等级」/ 英文「Effort」。
					const label = row.querySelector("[class*=\"cellLabel\"]")?.textContent ?? row.textContent ?? "";
					const text = label.trim();
					const isEffortRow = text.startsWith("Уровень рассуждения") || text.startsWith("Рассуждение")
						|| text === "Effort" || text.startsWith("Effort");
					if (isEffortRow) {
						event.preventDefault();
						event.stopPropagation();
						const current = currentSessionId(ctx.get("sessions"));
						if (current !== void 0) showPanel(current, row);
						else console.warn("[effort-slider] no session id");
						return;
					}
				}
				if (!host.contains(target)) hidePanel();
			};
			document.addEventListener("click", onDocClick, true);
			ctx.effect(() => () => {
				offThemeEvent();
				document.removeEventListener("click", onDocClick, true);
				hidePanel();
				host.remove();
			}, "dsh-effort-slider: effort panel");
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		// 导出便于 scripts/test-client.mjs 直接对两代官方快照形状做回归断言。
		exports.currentSessionId = currentSessionId;
		return module.exports;
	}
});

// devdsh-ui-locale: 92f6fe30ea25998260ea1d9569c6ca456b4caafa8870e26ecf5c1affe5f3ea0b
