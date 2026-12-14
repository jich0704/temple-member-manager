module.exports = function labelDesign(d) {
  const number = (value,min,max)=>Number.isInteger(value) && value>=min && value<=max;
  const fail = ()=>{throw Error('명패 문구와 위치를 확인해 주세요.');};
  if (typeof d?.text !== 'string' || d.text.length>40 || /[\p{Cc}\p{Cf}]/u.test(d.text) ||
      typeof d.mono !== 'boolean' || !number(d.line,0,299)) fail();
  const result = {text:d.text,mono:d.mono,line:d.line};
  if(d.classic===true) result.classic=true;
  if (d.background !== undefined) {
    const {png,fit,opacity}=d.background || {};
    if (!['cover','contain'].includes(fit) || !number(opacity,0,100) ||
        typeof png!=='string' || png.length>2800000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(png)) fail();
    const bytes=Buffer.from(png.slice(22),'base64');
    if (bytes.length<33 || bytes.toString('hex',0,8)!=='89504e470d0a1a0a' ||
        !number(bytes.readUInt32BE(16),1,800) || !number(bytes.readUInt32BE(20),1,800)) fail();
    result.background={png,fit,opacity};
  }
  for (const k of ['hall','lamp','name','caption']) {
    const {x,y,size,red,bold} = d[k] || {};
    if (!number(x,0,400) || !number(y,0,300) || !number(size,12,96) ||
        typeof red !== 'boolean' || typeof bold !== 'boolean') fail();
    result[k] = {x,y,size,red,bold};
  }
  return result;
};
