const http = require('node:http');
const { isIPv4 } = require('node:net');

const defaults = {
  base: '', style: 1, hall: 'deptName', lamp: 'empNo', name: 'userName',
  host: '', port: 18181, batch: 1, timeout: 30, mapping: 1,
  captionKey:'', captionText:'', imageKey:'', imageName:'',
  onlineKey:'online',
};

function local(ip) {
  return isIPv4(ip) && /^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

function config(input, full = true) {
  const value = Object.fromEntries(Object.keys(defaults).map(k=>[k,input?.[k] ?? defaults[k]]));
  const invalid = '서버 주소에 내부망 IPv4와 API 경로를 입력해 주세요.';
  let url;
  try { url = new URL(value.base); } catch { throw Error(invalid); }
  if (!['http:', 'https:'].includes(url.protocol) || !local(url.hostname) ||
      url.username || url.password || url.search || url.hash || !/^[/\w.-]+$/.test(url.pathname)) throw Error(invalid);
  value.base = url.origin + url.pathname.replace(/\/+$/, '');
  if(typeof value.onlineKey!=='string'|| !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value.onlineKey) ||
    ['power','rssi','routerid','mac','lastopreatetime'].includes(value.onlineKey.toLowerCase()))
    throw Error('장비의 온라인 상태 필드명을 확인해 주세요.');
  if (!full) return value;
  if (!local(value.host) || !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535)
    throw Error('이 PC의 내부망 IPv4와 수신 포트(1024~65535)를 확인해 주세요.');
  for (const [key,limit] of [['batch',100],['timeout',300]]) {
    if (!Number.isInteger(value[key]) || value[key] < 1 || value[key] > limit)
      throw Error('묶음 수량(1~100), 대기 시간(1~300초)을 확인해 주세요.');
  }
  return Object.assign(value, template(value));
}

function template(value) {
  if (!Number.isInteger(value?.style) || value.style < 1 || value.style > 2147483647)
    throw Error('템플릿 ID를 확인해 주세요.');
  if (!Number.isSafeInteger(value.mapping) || value.mapping < 1 || value.mapping > 2147483647)
    throw Error('제조사 서버의 매핑 ID를 확인해 주세요.');
  const keys = [value.hall,value.lamp,value.name];
  for (const [key,text,limit] of [[value.captionKey,value.captionText,40],[value.imageKey,value.imageName,128]]) {
    if (typeof key !== 'string' || typeof text !== 'string' || text.length>limit ||
        /[\p{Cc}\p{Cf}]/u.test(text) || !!key !== !!text.trim() || (!key && text))
      throw Error('선택 필드는 키와 값을 함께 입력하거나 모두 비워 주세요.');
    if (key) keys.push(key);
  }
  if (new Set(keys).size !== keys.length || keys.some(key=>typeof key !== 'string' ||
      !/^[a-zA-Z][\w]{0,63}$/.test(key) || ['mac','mappingtype','styleid','constructor','prototype'].includes(key)))
    throw Error('각 템플릿 필드에 서로 다른 영문 키를 입력해 주세요.');
  const {style,mapping,hall,lamp,name,captionKey,captionText,imageKey,imageName}=value;
  return {style,mapping,hall,lamp,name,captionKey,captionText,imageKey,imageName};
}

function payload(c, rows) {
  return rows.map(row=>({mac:row.deviceId,styleid:c.style,mappingtype:c.mapping,
    [c.hall]:row.hall,[c.lamp]:row.lamp,[c.name]:row.name,
    ...(c.captionKey && {[c.captionKey]:c.captionText}),
    ...(c.imageKey && {[c.imageKey]:c.imageName})}));
}

async function request(url, signal, data) {
  const response = await fetch(url, {
    method:data ? 'POST' : 'GET', redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
    ...(data && {headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}),
  });
  if (!response.ok) throw Error('HTTP '+response.status);
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8388608) throw Error('response size');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString());
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function mac(value) {
  if (Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value !== 'string' || !/^[\w.:-]{1,128}$/.test(value)) throw Error('라벨 ID 형식을 확인해 주세요.');
  return value;
}

async function inventory(c, signal, online) {
  let rows;
  try { rows = await request(c.base+'/associate/getTagsMsg',signal); }
  catch { throw Error('라벨 조회 실패: 주소, 인증 방식과 서버 응답을 확인해 주세요.'); }
  if (!Array.isArray(rows)) throw Error('장비 목록이 배열 형식이 아닙니다.');
  const ids = rows.map(row=>mac(row?.mac));
  if (new Set(ids).size !== ids.length) throw Error('서버에 중복된 라벨 ID가 있습니다.');
  // Absence from the registry, RSSI and timestamps do not establish reachability.
  rows.forEach((row,i)=>{
    const status=row[c.onlineKey];
    if (status===true || status===1 || status==='1') online?.set(ids[i],true);
    if (status===false || status===0 || status==='0') online?.set(ids[i],false);
  });
  return ids;
}

function update(c, rows, signal) {
  return request(c.base+'/associate/updateScreen',signal,payload(c,rows));
}

function listen(c, path, receive) {
  return new Promise((resolve,reject)=>{
    const source = new URL(c.base).hostname;
    const server = http.createServer({requestTimeout:5000,headersTimeout:5000},async (req,res)=>{
      try {
        if (req.socket.remoteAddress !== source || req.headers.origin || req.method !== 'POST' || req.url !== path)
          throw Error();
        let raw = '';
        req.setEncoding('utf8');
        for await (const part of req) {
          raw += part;
          if (raw.length > 131072) throw Error();
        }
        const body = JSON.parse(raw);
        const items = Array.isArray(body) ? body : [body];
        const results = items.map(item=>{
          if (typeof item?.result !== 'boolean') throw Error();
          return {id:mac(item.mac), ok:item.result};
        });
        receive(results);
        res.writeHead(200, {'Content-Type':'application/json'});
        res.end('true');
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
    server.on('error',()=>reject(Error('결과 수신을 시작하지 못했습니다. 이 PC의 IP와 포트를 확인해 주세요.')));
    server.listen(c.port,c.host,()=>resolve(()=>{
      server.close();
      server.closeAllConnections();
    }));
  });
}

module.exports = {defaults, config, template, payload, inventory, update, listen};
