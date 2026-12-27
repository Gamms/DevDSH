import { injectClientCarrierHtml, installClientScriptCarriers } from './client-script-carrier.js'

const CLIENT_MARK = 'data-vision-router-capability-benchmark'

export const CAPABILITY_BENCHMARK_CLIENT = String.raw`(function(){
  'use strict';
  var ENDPOINT = '/_dsh/vision-router/capability-benchmark';
  var CHAIN_ROOT = '#vr-vision-backend-chain';
  var ROW_SELECTOR = CHAIN_ROOT + ' .vr-chain-row';
  var CONTROL_ATTR = 'data-vr-capability-control';
  var MODAL_ATTR = 'data-vr-capability-modal';
  var AUTO_INTRO_ATTR = 'data-vr-auto-intro-modal';
  var AUTO_INTRO_KEY = 'vision-router:auto-intro-v2';
  var MANUAL_MODEL_ID = '__vision_router_manual_model__';
  var SCORE_ORDER = ['structured', 'ocr', 'document', 'grounding', 'general'];
  var LABELS = {
    structured: ['结构化', 'Структурированно'], ocr: ['OCR', 'OCR'], document: ['文档', 'Документ'],
    grounding: ['定位', 'Координаты'], general: ['通用', 'Основное']
  };
  var snapshot, snapshotPromise, scanTimer, pollTimer;
  var snapshotAt = 0;
  var rowControls = typeof WeakMap === 'function' ? new WeakMap() : undefined;

  function zh(){
    try { return String(document.documentElement.lang || '').toLowerCase().startsWith('zh'); }
    catch (_) { return true; }
  }
  function text(cn, en){ return zh() ? cn : en; }
  function css(node, styles){ Object.keys(styles || {}).forEach(function(k){ node.style[k] = styles[k]; }); return node; }
  function controllerTimeout(ms){
    if (typeof AbortController !== 'function') return { signal: undefined, clear: function(){} };
    var controller = new AbortController();
    var timer = setTimeout(function(){ controller.abort(); }, ms);
    return { signal: controller.signal, clear: function(){ clearTimeout(timer); } };
  }
  function invalidateSnapshot(){ snapshot = undefined; snapshotAt = 0; }
  async function fetchSnapshot(force){
    var now = Date.now();
    if (!force && snapshot && now - snapshotAt < 700) return snapshot;
    if (snapshotPromise) return snapshotPromise;
    snapshotPromise = (async function(){
      var timeout = controllerTimeout(3000);
      try {
        var response = await fetch(ENDPOINT, { method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', signal: timeout.signal });
        if (!response || !response.ok) throw new Error('HTTP ' + (response && response.status));
        var body = await response.json();
        if (!body || body.ok !== true || !Array.isArray(body.candidates) || !Array.isArray(body.jobs)) throw new Error('invalid benchmark snapshot');
        snapshot = body; snapshotAt = Date.now(); return body;
      } finally { timeout.clear(); snapshotPromise = undefined; }
    })();
    return snapshotPromise;
  }

  function rowSelection(row){
    var selects = row && row.querySelectorAll ? row.querySelectorAll('select') : [];
    return {
      provider: selects[0] && typeof selects[0].value === 'string' ? selects[0].value.trim() : '',
      model: selects[1] && typeof selects[1].value === 'string' ? selects[1].value.trim() : ''
    };
  }
  function completeSelection(v){ return !!v && !!v.provider && !!v.model && v.model !== MANUAL_MODEL_ID; }
  function findCandidate(body, row){
    var selected = rowSelection(row);
    if (!completeSelection(selected) || !body || !Array.isArray(body.candidates)) return undefined;
    return body.candidates.find(function(c){ return c && c.provider === selected.provider && c.model === selected.model; });
  }
  function latestJob(body, key){
    if (!body || !Array.isArray(body.jobs) || !key) return undefined;
    var jobs = body.jobs.filter(function(j){ return j && j.key === key; });
    jobs.sort(function(a,b){
      var rank = function(j){ return j.state === 'running' ? 0 : j.state === 'queued' ? 1 : 2; };
      return rank(a) - rank(b) || Number(b.enqueuedAt || 0) - Number(a.enqueuedAt || 0);
    });
    return jobs[0];
  }
  function presentationBackground(candidate){
    var presentation=candidate&&candidate.presentation;
    var background=presentation&&presentation.background;
    return background&&typeof background==='object'?background:undefined;
  }
  function modeText(mode){
    if (mode === 'full') return text('完整测评', 'Полная оценка');
    return text('快速测评', 'Быстрая оценка');
  }
  function seconds(ms){
    var n = Number(ms); if (!Number.isFinite(n) || n < 0) return '';
    return n < 1000 ? Math.round(n) + 'ms' : (n / 1000).toFixed(n < 10000 ? 1 : 0) + 's';
  }
  function ageText(at){
    var n = Number(at); if (!Number.isFinite(n) || n <= 0) return '';
    var days = Math.max(0, Math.floor((Date.now() - n) / 86400000));
    return days === 0 ? text('刚刚', 'только что') : text(days + '天前', days + 'd ago');
  }
  function axisLabel(axis){ var pair = LABELS[axis] || [axis, axis]; return zh() ? pair[0] : pair[1]; }
  function coverageOf(measured){
    if (!measured) return [];
    if (Array.isArray(measured.measuredAxes)) return SCORE_ORDER.filter(function(a){ return measured.measuredAxes.indexOf(a) >= 0; });
    if (Array.isArray(measured.coverage)) return SCORE_ORDER.filter(function(a){ return measured.coverage.indexOf(a) >= 0; });
    var scores = measured.scores || {};
    return SCORE_ORDER.filter(function(a){ return Number.isFinite(Number(scores[a])); });
  }
  function coverageText(measured){
    var items = coverageOf(measured); return items.length ? items.map(axisLabel).join(' / ') : text('无已测能力', 'Нет замеров');
  }
  function coverageKindText(measured){
    var axes = coverageOf(measured);
    var full = measured && (measured.coverageKind === 'full' || axes.length === SCORE_ORDER.length);
    if (full) return text('完整能力', 'Полный профиль возможностей');
    var basic = axes.indexOf('ocr') >= 0 && axes.indexOf('general') >= 0;
    return basic ? text('基本能力', 'Базовый профиль возможностей') : text('部分能力', 'Частичный профиль возможностей');
  }
  function axisMeasuredAt(measured, axis){
    var map = measured && measured.measuredAtByAxis;
    var value = Number(map && map[axis]);
    if (Number.isFinite(value) && value > 0) return value;
    value = Number(measured && measured.measuredAt);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  function axisStateText(measured,axis){
    var age=ageText(axisMeasuredAt(measured,axis));
    return age || text('已测','Измерено');
  }
  function measuredMetaText(measured){
    if (!measured) return '';
    return coverageKindText(measured) + ' · ' + coverageText(measured);
  }
  function compactMeasuredText(measured){
    return coverageKindText(measured) + ' · ' + coverageText(measured);
  }

  function errorLabel(value){
    var labels = {
      auth: ['鉴权失败','Ошибка аутентификации'], 'rate-limit': ['触发限流','Превышен лимит запросов'], timeout: ['请求超时','Истекло время'],
      'unsupported-image': ['模型拒绝图片','Модель отклонила изображения'], 'visual-proof': ['视觉验证未通过','Визуальная проверка не прошла'], unavailable: ['模型暂不可用','Модель недоступна'],
      protocol: ['测评协议暂不支持','Протокол оценки не поддерживается'], infrastructure: ['测评组件异常','Сбой инфраструктуры оценки'],
      network: ['网络失败','Сбой сети'], cancelled: ['已取消','Отменено'], provider: ['模型调用失败','Ошибка вызова провайдера']
    };
    var pair = labels[value && value.errorClass] || labels.provider; return zh() ? pair[0] : pair[1];
  }
  function statusNode(control){ return control && control.querySelector('[data-vr-capability-status]'); }
  function buttonNode(control){ return control && control.querySelector('[data-vr-capability-primary]'); }
  function setStatus(control, message, detail){
    var n=statusNode(control);if(!n)return;
    var next=message||'',title=detail||message||'';
    if(n.textContent!==next)n.textContent=next;
    if(n.title!==title)n.title=title;
  }
  function setPrimary(control, label, action, visible, disabled){
    var b=buttonNode(control);if(!b)return;
    var nextLabel=label||'',nextAction=action||'',nextHidden=visible===false,nextDisabled=disabled===true;
    if(b.textContent!==nextLabel)b.textContent=nextLabel;
    if(b.dataset.action!==nextAction)b.dataset.action=nextAction;
    if(b.hidden!==nextHidden)b.hidden=nextHidden;
    if(b.disabled!==nextDisabled)b.disabled=nextDisabled;
  }
  function setData(control,key,value){
    if(!control||!control.dataset)return;
    var next=value===undefined?undefined:String(value);
    if(next===undefined){if(Object.prototype.hasOwnProperty.call(control.dataset,key))delete control.dataset[key];return;}
    if(control.dataset[key]!==next)control.dataset[key]=next;
  }

  function renderControl(row, control, body){
    var candidate=findCandidate(body,row), selection=rowSelection(row);
    setData(control,'selection',selection.provider+'\\u0000'+selection.model);
    setData(control,'jobId',undefined);
    if(!candidate){
      setData(control,'candidateKey',undefined);setData(control,'cloudCostWarning',undefined);
      setStatus(control,text('当前选择尚未进入Auto测评候选池；测试识图仍可直接验证当前模型','Эта модель ещё не в наборе оценки «Авто»; «Проверить зрение» всё равно может её проверить'));
      setPrimary(control,text('测评','Оценка'),'menu',false);return;
    }
    setData(control,'candidateKey',candidate.key||'');
    setData(control,'cloudCostWarning',candidate.cloudCostWarning===true?'1':'0');
    var job=latestJob(body,candidate.key);
    if(job&&job.state==='running'){
      var current=job.currentIntent?axisLabel(job.currentIntent):'';
      var msg=text('正在测评 ','Оценивается ')+Number(job.completed||0)+'/'+Number(job.total||0);
      if(current)msg+=' · '+current;if(Number(job.elapsedMs)>0)msg+=' · '+seconds(job.elapsedMs);
      setStatus(control,msg);setData(control,'jobId',job.id||'');setPrimary(control,text('停止','Остановить'),'cancel',true);return;
    }
    if(job&&job.state==='queued'){
      setStatus(control,text('排队中 · 第','В очереди · №')+Number(job.position||1)+text('位 · ',' · ')+modeText(job.mode));
      setData(control,'jobId',job.id||'');setPrimary(control,text('取消','Отмена'),'cancel',true);return;
    }
    var background=presentationBackground(candidate);
    if(!background){
      setStatus(control,text('能力状态暂不可用','Статус возможностей недоступен'));
      setPrimary(control,text('测评','Оценка'),'menu',candidate.benchmarkable===true);return;
    }
    if(background.state==='running'){
      var run=background.running||{};
      var backgroundAxis=run.axis?axisLabel(run.axis):'';
      var backgroundCompleted=Math.max(0,Number(run.completed||0));
      var backgroundTotal=Math.max(0,Number(run.total||0));
      var backgroundMsg=backgroundTotal>0
        ? text('正在测评 ','Оценивается ')+backgroundCompleted+'/'+backgroundTotal
        : text('正在测评','Идёт оценка');
      if(backgroundAxis)backgroundMsg+=' · '+backgroundAxis;
      if(Number(run.elapsedMs)>=0&&Number.isFinite(Number(run.elapsedMs)))backgroundMsg+=' · '+seconds(run.elapsedMs);
      backgroundMsg+=text(' · 后台自动',' · в фоне');
      setStatus(control,backgroundMsg);
      setPrimary(control,text('测评中','Идёт оценка'),'menu',candidate.benchmarkable===true,true);return;
    }
    if(background.state==='measured-text-only'){
      setStatus(control,text('实测仅文本 · 图片请求被模型拒绝 · 后台不再自动测','По замеру только текст · изображения отклонены · фоновая оценка остановлена'));
      setPrimary(control,text('测评','Оценка'),'menu',candidate.benchmarkable===true);return;
    }
    if(background.state==='deferred'||background.state==='stopped'){
      var deferred=background.deferred||{errorClass:background.reason||'provider',retryable:background.state==='deferred'};
      var deferredAxis=deferred.axis?axisLabel(deferred.axis):'';
      var deferredReason=errorLabel(deferred);
      var deferredMsg=background.state==='deferred'
        ? text('后台测评暂缓','Фоновая оценка отложена')+(deferredAxis?' · '+deferredAxis:'')+' · '+deferredReason+text(' · 稍后自动重试',' · повтор позже')
        : text('后台测评停止','Фоновая оценка остановлена')+(deferredAxis?' · '+deferredAxis:'')+' · '+deferredReason+text(' · 不再自动重试',' · без автоповтора');
      if(candidate.measured)deferredMsg=compactMeasuredText(candidate.measured)+' · '+deferredMsg;
      setStatus(control,deferredMsg,deferred.errorCode||deferredReason);
      setPrimary(control,text('测评','Оценка'),'menu',candidate.benchmarkable===true);return;
    }
    if(job&&job.state==='failed'){
      var failed=errorLabel(job);
      setStatus(control,candidate.measured?compactMeasuredText(candidate.measured)+text(' · 最近：',' · Последняя: ')+failed:failed,job.error||failed);
      setPrimary(control,text('测评','Оценка'),'menu',candidate.benchmarkable===true);return;
    }
    if(background.state==='measured-waiting'){
      setStatus(control,compactMeasuredText(candidate.measured)+text(' · 等待后台补测',' · ожидает фоновой оценки'),measuredMetaText(candidate.measured));
    }else if(background.state==='measured'){
      setStatus(control,compactMeasuredText(candidate.measured),measuredMetaText(candidate.measured));
    }else if(background.state==='paused'){
      setStatus(control,text('后台测评已暂停 · 当前任务结束后继续','Фоновая оценка на паузе · продолжится после текущей работы'));
    }else if(background.state==='awaiting-verification'){
      setStatus(control,text('Host标记仅文本 · 等待实际后台测评验证','DSH: только текст · ожидается фоновая проверка'));
    }else if(background.state==='waiting'){
      setStatus(control,text('等待后台测评 · Auto暂时保持设置顺序','Ожидает фоновой оценки · «Авто» пока сохраняет заданный порядок'));
    }else if(background.state==='declared-text-only'){
      setStatus(control,text('Host标记仅文本 · 仅作提示；可用测试识图/测评实际验证','DSH: только текст · справочно; проверьте через «Проверить зрение» или оценку'));
    }else if(background.state==='unavailable'){
      setStatus(control,text('暂不可测评','Оценка недоступна'));
    }else if(background.state==='policy-excluded'){
      setStatus(control,text('尚未测评 · 当前后台模式不会自动测此模型','Не оценено · текущий фоновый режим эту модель не проверяет'));
    }else{
      setStatus(control,text('尚未测评 · Auto暂时保持设置顺序','Не оценено · «Авто» пока сохраняет заданный порядок'));
    }
    setPrimary(control,text('测评','Оценка'),'menu',candidate.benchmarkable===true);
  }

  function removeControl(row){
    if (!row) return; var control = rowControls && rowControls.get(row);
    if (!control && row.querySelector) control = row.querySelector('[' + CONTROL_ATTR + ']');
    if (control && control.remove) control.remove(); if (rowControls) rowControls.delete(row);
    if (row.dataset && Object.prototype.hasOwnProperty.call(row.dataset,'vrCapabilityOldFlexWrap')) { row.style.flexWrap = row.dataset.vrCapabilityOldFlexWrap; delete row.dataset.vrCapabilityOldFlexWrap; }
  }
  function makeControl(row){
    if (!row || !row.style) return undefined;
    if (row.dataset && !Object.prototype.hasOwnProperty.call(row.dataset,'vrCapabilityOldFlexWrap')) row.dataset.vrCapabilityOldFlexWrap = row.style.flexWrap || '';
    row.style.flexWrap = 'wrap';
    var control = css(document.createElement('div'), { display:'flex', alignItems:'center', justifyContent:'space-between', gap:'10px', flex:'1 0 100%', width:'100%', minWidth:'0', marginTop:'1px', paddingTop:'2px' });
    control.setAttribute(CONTROL_ATTR,'1');
    var status = css(document.createElement('span'), { fontSize:'12px', opacity:'0.72', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', minWidth:'0', flex:'1 1 auto' });
    status.setAttribute('data-vr-capability-status','1');
    var button = css(document.createElement('button'), { font:'inherit', padding:'4px 12px', border:'1px solid currentColor', borderRadius:'8px', background:'transparent', color:'inherit', cursor:'pointer', flex:'0 0 auto' });
    button.type='button'; button.setAttribute('data-vr-capability-primary','1');
    control.appendChild(status); control.appendChild(button); row.appendChild(control); if (rowControls) rowControls.set(row,control);
    button.addEventListener('click',function(event){ event.preventDefault(); event.stopPropagation(); if (button.dataset.action === 'cancel') return void cancel(control); void openBenchmarkModal(row,control); });
    return control;
  }
  function controlFor(row){
    var control = rowControls && rowControls.get(row); if (control && control.isConnected !== false) return control;
    control = row && row.querySelector ? row.querySelector('[' + CONTROL_ATTR + ']') : undefined; if (control && rowControls) rowControls.set(row,control); return control;
  }
  function closeModal(){ var current = document.querySelector('[' + MODAL_ATTR + ']'); if (current && current.remove) current.remove(); }
  function autoIntroSeen(){ try{return window.localStorage&&window.localStorage.getItem(AUTO_INTRO_KEY)==='1';}catch(_){return false;} }
  function markAutoIntroSeen(){ try{if(window.localStorage)window.localStorage.setItem(AUTO_INTRO_KEY,'1');}catch(_){} }
  function closeAutoIntro(){ var current=document.querySelector('['+AUTO_INTRO_ATTR+']');if(current&&current.remove)current.remove(); }
  function showAutoIntroOnce(){
    if(autoIntroSeen()||document.querySelector('['+AUTO_INTRO_ATTR+']'))return;
    markAutoIntroSeen();
    var overlay=css(document.createElement('div'),{position:'fixed',inset:'0',zIndex:'2147483646',background:'rgba(0,0,0,.28)',display:'flex',alignItems:'center',justifyContent:'center',padding:'20px'});overlay.setAttribute(AUTO_INTRO_ATTR,'1');
    var panel=css(document.createElement('div'),{width:'min(440px, calc(100vw - 32px))',background:'Canvas',color:'CanvasText',border:'1px solid rgba(127,127,127,.25)',borderRadius:'16px',boxShadow:'0 18px 60px rgba(0,0,0,.22)',padding:'18px'});
    var heading=css(document.createElement('div'),{fontSize:'17px',fontWeight:'700'});heading.textContent=text('已开启 Auto','Авто включено');panel.appendChild(heading);
    var body=css(document.createElement('div'),{fontSize:'13px',lineHeight:'1.65',opacity:'0.8',marginTop:'10px'});body.textContent=text('Vision Router会根据已有实测能力自动调整识图模型优先顺序。开启Auto本身不会启动测评，也不会产生额外Benchmark请求。','Обработчик изображений может менять приоритет vision-моделей по имеющимся замерам. Включение «Авто» само по себе не запускает оценку и не создаёт лишних запросов.');panel.appendChild(body);
    var background=css(document.createElement('div'),{fontSize:'13px',lineHeight:'1.65',opacity:'0.8',marginTop:'8px'});background.textContent=text('后台测评由「后台补充能力数据」单独控制。若开启后台测评，可以直接关闭设置页面，任务会在DSH中继续；选择「所有模型」时云端API可能产生费用。','Фоновая оценка настраивается отдельно. Если она включена, страницу настроек можно закрыть — задача продолжится в DSH; вариант «Все модели» может тратить платный облачный API.');panel.appendChild(background);
    var ok=css(document.createElement('button'),{display:'block',margin:'16px 0 0 auto',padding:'7px 14px',border:'1px solid rgba(127,127,127,.28)',borderRadius:'8px',background:'rgba(127,127,127,.10)',color:'inherit',cursor:'pointer',font:'inherit'});ok.type='button';ok.textContent=text('知道了','Понятно');ok.addEventListener('click',closeAutoIntro);panel.appendChild(ok);
    overlay.appendChild(panel);document.body.appendChild(overlay);overlay.addEventListener('click',function(event){if(event.target===overlay)closeAutoIntro();});
  }
  function scheduleAutoIntroAfterEnable(){
    if(autoIntroSeen())return;
    var chain=document.querySelector(CHAIN_ROOT);if(chain&&chain.dataset&&chain.dataset.vrRoutingMode==='auto')return;
    var tries=0;function check(){tries+=1;var current=document.querySelector(CHAIN_ROOT);if(current&&current.dataset&&current.dataset.vrRoutingMode==='auto'){showAutoIntroOnce();return;}if(tries<60)setTimeout(check,50);}setTimeout(check,50);
  }
  function modalButton(label, description, action, tone){
    var button = css(document.createElement('button'), { display:'block', width:'100%', textAlign:'left', padding:'12px 14px', border:'1px solid rgba(127,127,127,.22)', borderRadius:'10px', background:tone === 'primary' ? 'rgba(127,127,127,.10)' : 'transparent', color:'inherit', cursor:'pointer', font:'inherit' });
    button.type='button'; button.dataset.modalAction=action;
    var title=css(document.createElement('div'),{fontWeight:'600'}); title.textContent=label; button.appendChild(title);
    if (description) { var desc=css(document.createElement('div'),{fontSize:'12px',opacity:'0.66',marginTop:'3px'}); desc.textContent=description; button.appendChild(desc); }
    return button;
  }

  function appendMeasuredDetails(container, measured){
    if (!measured) return;
    var card=css(document.createElement('div'),{marginTop:'16px',padding:'12px 14px',border:'1px solid rgba(127,127,127,.22)',borderRadius:'10px'});
    var title=css(document.createElement('div'),{fontWeight:'650'}); title.textContent=coverageKindText(measured)+' · '+coverageText(measured); card.appendChild(title);
    var meta=css(document.createElement('div'),{fontSize:'12px',opacity:'0.66',marginTop:'4px'}); meta.textContent=text('测评时间只作记录；测评耗时是当次Benchmark观测，不代表当前速度，也不用于Speed/综合排序。','Время замера справочное. Задержка оценки — прошлое наблюдение, не текущая скорость, и не используется режимами «Скорость» и «Сбалансированно».'); card.appendChild(meta);
    var grid=css(document.createElement('div'),{display:'grid',gridTemplateColumns:'minmax(72px,1fr) auto auto minmax(104px,1.2fr)',columnGap:'10px',rowGap:'7px',marginTop:'12px',fontSize:'12px',alignItems:'center'});
    var headers=[text('能力','Возможность'),text('分数','Оценка'),text('测评耗时','Задержка при оценке'),text('测评时间','Измерено')];
    headers.forEach(function(label){var h=document.createElement('div');h.textContent=label;h.style.opacity='0.56';h.style.fontSize='11px';grid.appendChild(h);});
    var scores=measured.scores||{}, latencies=measured.benchmarkMedianLatencyMs||{};
    SCORE_ORDER.forEach(function(axis){
      var score=Number(scores[axis]), latency=Number(latencies[axis]), covered=Number.isFinite(score);
      var a=document.createElement('div'); a.textContent=axisLabel(axis); a.style.opacity=covered?'1':'0.56';
      var b=document.createElement('div'); b.textContent=covered?String(Math.round(score*100)):text('— 未测','— не проверено'); b.style.fontVariantNumeric='tabular-nums';
      var c=document.createElement('div'); c.textContent=covered&&Number.isFinite(latency)?seconds(latency):'—'; c.style.fontVariantNumeric='tabular-nums'; c.style.opacity='0.72';
      var d=document.createElement('div'); d.textContent=covered?axisStateText(measured,axis):'—'; d.style.opacity=covered?'0.78':'0.56'; d.style.whiteSpace='nowrap';
      grid.appendChild(a); grid.appendChild(b); grid.appendChild(c); grid.appendChild(d);
    });
    card.appendChild(grid); container.appendChild(card);
  }
  function diagnosticSummary(diag){ var score=Math.round(Number(diag&&diag.score||0)*100), iou=Number(diag&&diag.iou||0); return text('定位 '+score+' · IoU '+iou.toFixed(3),'Grounding '+score+' · IoU '+iou.toFixed(3)); }
  function appendDiagnosticDetails(container,diag){
    if(!diag)return; var card=css(document.createElement('div'),{marginTop:'10px',padding:'12px 14px',border:'1px solid rgba(127,127,127,.22)',borderRadius:'10px'});
    var title=css(document.createElement('div'),{fontWeight:'600'}); title.textContent=text('定位能力','Координаты'); card.appendChild(title);
    var summary=css(document.createElement('div'),{marginTop:'5px'}); summary.textContent=diagnosticSummary(diag); card.appendChild(summary);
    var details=css(document.createElement('details'),{marginTop:'10px'}), s=document.createElement('summary'); s.textContent=text('开发者信息','Сведения для разработчика'); s.style.cursor='pointer'; details.appendChild(s);
    var pre=css(document.createElement('pre'),{whiteSpace:'pre-wrap',wordBreak:'break-word',fontSize:'11px',opacity:'0.72',margin:'8px 0 0'}), lines=[];
    lines.push('parse='+String(diag.parseSource||'none')+'  shape='+String(diag.responseShape||'none'));
    lines.push('space='+String(diag.coordinateSpace||'none')+'  formatValid='+String(diag.formatValid===true));
    if(Array.isArray(diag.parsed))lines.push('parsed='+JSON.stringify(diag.parsed)); if(diag.normalized)lines.push('normalized='+JSON.stringify(diag.normalized));
    if(Array.isArray(diag.candidateSpaces)&&diag.candidateSpaces.length)lines.push('candidateSpaces='+diag.candidateSpaces.join(',')); pre.textContent=lines.join('\\n'); details.appendChild(pre); card.appendChild(details); container.appendChild(card);
  }
  function costNote(candidate){
    var continueText=text('测评开始后可关闭设置页面，任务会在DSH中继续；稍后回来可查看结果。','После запуска оценки страницу настроек можно закрыть: задача продолжится в DSH, результаты будут доступны при возврате.');
    if(!candidate||candidate.cloudCostWarning!==true)return continueText;
    return continueText+' '+text('云端测评会发送生成的测试图片，快速约3次、完整约6次，可能产生API费用。','Облачная оценка отправляет сгенерированные тестовые изображения: около 3 запросов для быстрой и 6 для полной; это может тратить платный API.');
  }

  async function openBenchmarkModal(row,control){
    var body; try{body=await fetchSnapshot(true);}catch(error){setStatus(control,text('能力测评服务暂不可用','Оценка возможностей недоступна')+': '+String(error&&error.message||error));return;}
    var candidate=findCandidate(body,row); if(!candidate)return; closeModal();
    var candidateBackground=presentationBackground(candidate);
    var isMeasuredTextOnly=!!candidateBackground&&candidateBackground.state==='measured-text-only';
    var overlay=css(document.createElement('div'),{position:'fixed',inset:'0',zIndex:'2147483646',background:'rgba(0,0,0,.28)',display:'flex',alignItems:'center',justifyContent:'center',padding:'20px'}); overlay.setAttribute(MODAL_ATTR,'1');
    var panel=css(document.createElement('div'),{width:'min(520px, calc(100vw - 32px))',maxHeight:'min(700px, calc(100vh - 40px))',overflow:'auto',background:'Canvas',color:'CanvasText',border:'1px solid rgba(127,127,127,.25)',borderRadius:'16px',boxShadow:'0 18px 60px rgba(0,0,0,.22)',padding:'18px'});
    var head=css(document.createElement('div'),{display:'flex',alignItems:'flex-start',justifyContent:'space-between',gap:'12px'}), wrap=document.createElement('div');
    var heading=css(document.createElement('div'),{fontSize:'17px',fontWeight:'700'}); heading.textContent=text('模型测评','Оценка модели');
    var model=css(document.createElement('div'),{fontSize:'12px',opacity:'0.68',marginTop:'3px'}); model.textContent=candidate.provider+' / '+candidate.model;
    var close=css(document.createElement('button'),{border:'0',background:'transparent',color:'inherit',fontSize:'24px',cursor:'pointer',lineHeight:'1'}); close.type='button'; close.textContent='×'; close.addEventListener('click',closeModal);
    wrap.appendChild(heading);wrap.appendChild(model);head.appendChild(wrap);head.appendChild(close);panel.appendChild(head);
    if(isMeasuredTextOnly){var verdict=css(document.createElement('div'),{marginTop:'16px',opacity:'0.78'});verdict.textContent=text('此前已实测：该精确模型调用拒绝图片。后台不会继续消耗请求；你仍可在这里主动重新测评。','По прошлому замеру эта модель отклонила изображение. Фоновая оценка остановлена, но здесь можно запустить оценку снова.');panel.appendChild(verdict);}
    else if(candidate.measured)appendMeasuredDetails(panel,candidate.measured); else { var empty=css(document.createElement('div'),{marginTop:'16px',opacity:'0.72'}); empty.textContent=candidate.imageCapability==='text-only'?text('Host当前将此模型标记为仅文本；该标签只作提示，本次测评仍会实际发送图片验证。','DSH помечает эту модель как текстовую; метка справочная, оценка всё равно отправит изображения для проверки.'):text('尚未测评。Auto不会根据模型名称推断能力，暂时保持你的设置顺序。','Не оценено. «Авто» не определяет возможности по имени модели и пока сохраняет ваш порядок.');panel.appendChild(empty); }
    var list=css(document.createElement('div'),{display:'grid',gap:'8px',marginTop:'16px'});
    list.appendChild(modalButton(candidate.measured||isMeasuredTextOnly?text('快速重测','Быстрая повторная проверка'):text('快速测评','Быстрая оценка'),text('约3次请求 · 预计1–3分钟 · OCR + 通用','Около 3 запросов · примерно 1–3 мин · OCR + общее'),'quick','primary'));
    list.appendChild(modalButton(candidate.measured||isMeasuredTextOnly?text('完整重测','Полная повторная проверка'):text('完整测评','Полная оценка'),text('约6次请求 · 预计3–8分钟 · 结构化 + OCR + 文档 + 定位 + 通用','Около 6 запросов · примерно 3–8 мин · структура + OCR + документ + координаты + общее'),'full'));
    panel.appendChild(list);
    var noteText=costNote(candidate); if(noteText){var note=css(document.createElement('div'),{fontSize:'11px',opacity:'0.58',marginTop:'12px'});note.textContent=noteText;panel.appendChild(note);}
    var diag=!isMeasuredTextOnly&&candidate.measured&&candidate.measured.groundingDiagnostic;
    if(diag)appendDiagnosticDetails(panel,diag);
    overlay.appendChild(panel);document.body.appendChild(overlay);
    overlay.addEventListener('click',function(event){if(event.target===overlay)closeModal();});
    panel.addEventListener('click',function(event){var target=event&&event.target, button=target&&target.closest?target.closest('[data-modal-action]'):undefined;if(!button||!panel.contains(button))return;var action=button.dataset.modalAction;closeModal();var force=candidate.imageCapability==='text-only';if(action==='full')return void enqueue(row,control,'full',force);return void enqueue(row,control,'quick',force);});
  }

  async function enqueue(row,control,mode,force){
    var body=await fetchSnapshot(true), candidate=findCandidate(body,row);if(!candidate||!candidate.key)return;setStatus(control,text('正在加入测评队列…','Добавление в очередь оценки…'));var timeout=controllerTimeout(8000);
    try{var response=await fetch(ENDPOINT,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},cache:'no-store',body:JSON.stringify({key:candidate.key,mode:mode,force:force===true}),signal:timeout.signal});var result=await response.json().catch(function(){return{};});if(!response.ok||!result||result.ok!==true)throw new Error(String(result&&(result.error||result.code)||('HTTP '+response.status)));invalidateSnapshot();await refreshAll(true);}catch(error){setStatus(control,text('加入队列失败：','Не удалось поставить в очередь: ')+String(error&&error.message||error));}finally{timeout.clear();}
  }
  async function cancel(control){
    var jobId=control&&control.dataset.jobId;if(!jobId)return;var timeout=controllerTimeout(8000);
    try{var response=await fetch(ENDPOINT,{method:'DELETE',headers:{'content-type':'application/json',accept:'application/json'},cache:'no-store',body:JSON.stringify({jobId:jobId}),signal:timeout.signal});var result=await response.json().catch(function(){return{};});if(!response.ok||!result||result.ok!==true)throw new Error(String(result&&(result.error||result.code)||('HTTP '+response.status)));invalidateSnapshot();await refreshAll(true);}catch(error){setStatus(control,text('取消失败：','Не удалось отменить: ')+String(error&&error.message||error));}finally{timeout.clear();}
  }
  function manualActive(body){return !!(body&&Array.isArray(body.jobs)&&body.jobs.some(function(job){return job&&(job.state==='queued'||job.state==='running');}));}
  function backgroundPending(body){
    if(!body||!Array.isArray(body.candidates))return false;
    for(var i=0;i<body.candidates.length;i+=1){
      var background=presentationBackground(body.candidates[i]);
      if(!background)continue;
      if(background.state==='running'||background.state==='waiting'||background.state==='paused'||background.state==='awaiting-verification'||background.state==='measured-waiting')return true;
      if(background.state==='deferred'&&background.deferred&&background.deferred.retryable===true)return true;
    }
    return false;
  }
  function backgroundRunning(body){
    if(!body||!Array.isArray(body.candidates))return false;
    return body.candidates.some(function(candidate){var background=presentationBackground(candidate);return !!background&&background.state==='running';});
  }
  function pollDelay(body){
    if(manualActive(body)||backgroundRunning(body))return 1000;
    if(backgroundPending(body))return 3000;
    return 0;
  }
  function schedulePoll(body){
    if(pollTimer!==undefined)clearTimeout(pollTimer);pollTimer=undefined;
    var delay=pollDelay(body);if(!delay)return;
    pollTimer=setTimeout(function(){pollTimer=undefined;invalidateSnapshot();void refreshAll(true);},delay);
  }
  async function refreshAll(force){
    if(typeof document==='undefined'||typeof document.querySelectorAll!=='function')return;var rows=document.querySelectorAll(ROW_SELECTOR);
    Array.prototype.forEach.call(rows,function(row){if(!completeSelection(rowSelection(row)))removeControl(row);else if(!controlFor(row))makeControl(row);});
    var body;try{body=await fetchSnapshot(force===true);}catch(error){Array.prototype.forEach.call(rows,function(row){var control=controlFor(row);if(control)setStatus(control,text('能力测评服务暂不可用','Оценка возможностей недоступна')+': '+String(error&&error.message||error));});return;}
    Array.prototype.forEach.call(rows,function(row){if(!completeSelection(rowSelection(row)))return;var control=controlFor(row)||makeControl(row);if(control)renderControl(row,control,body);});schedulePoll(body);
  }
  function scheduleScan(force){if(scanTimer!==undefined)return;scanTimer=setTimeout(function(){scanTimer=undefined;void refreshAll(force===true);},50);}
  function nodeTouchesChain(node){if(!node||node.nodeType!==1)return false;try{if(node.matches&&(node.matches(CHAIN_ROOT)||node.matches(ROW_SELECTOR)))return true;if(node.querySelector&&node.querySelector(CHAIN_ROOT+', '+ROW_SELECTOR))return true;}catch(_){}return false;}
  function install(){
    if(typeof document==='undefined')return;
    document.addEventListener('change',function(event){var target=event&&event.target,row=target&&target.closest?target.closest(ROW_SELECTOR):undefined;if(!row)return;invalidateSnapshot();scheduleScan(true);},true);
    document.addEventListener('click',function(event){var target=event&&event.target&&event.target.closest?event.target.closest('.vr-routing-choice[data-value="auto"]'):undefined;if(target)scheduleAutoIntroAfterEnable();},true);
    document.addEventListener('keydown',function(event){if(event&&event.key==='Escape'){closeModal();closeAutoIntro();}});
    try{window.addEventListener('vision-router:capability-updated',function(){invalidateSnapshot();scheduleScan(true);});}catch(_){}
    if(typeof MutationObserver==='function'){var observer=new MutationObserver(function(records){for(var i=0;i<records.length;i+=1){var added=records[i]&&records[i].addedNodes;for(var j=0;added&&j<added.length;j+=1){if(nodeTouchesChain(added[j])){scheduleScan(false);return;}}}});observer.observe(document,{childList:true,subtree:true});}
    scheduleScan(true);
  }
  try{install();}catch(_){}
})();`

export function injectCapabilityBenchmarkClient(html) {
  return injectClientCarrierHtml(html, CLIENT_MARK, CAPABILITY_BENCHMARK_CLIENT)
}

export function installCapabilityBenchmarkClient(ctx) {
  installClientScriptCarriers(ctx, {
    marker: CLIENT_MARK,
    prelude: CAPABILITY_BENCHMARK_CLIENT,
    label: 'vision-router: capability benchmark client',
    injectHtml: injectCapabilityBenchmarkClient,
  })
}
