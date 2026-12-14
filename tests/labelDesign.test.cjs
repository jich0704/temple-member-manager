const test = require('node:test');
const assert = require('node:assert/strict');
const validate = require('../electron/services/labelDesign.cjs');

test('label design: only editable layout properties are stored',()=>{
  const layer={x:200,y:110,size:62,bold:true,red:false};
  const design={name:layer,hall:layer,lamp:layer,caption:layer,text:'봉축',mono:false,line:80};
  assert.deepEqual(validate({...design,other:'ignore'}),design);
  assert.throws(()=>validate({...design,text:'x'.repeat(41)}));
  assert.throws(()=>validate({...design,name:{...layer,size:999}}));
  assert.throws(()=>validate({...design,caption:{...layer,y:-1}}));
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const background={png,fit:'contain',opacity:30};
  assert.deepEqual(validate({...design,background}).background,background);
  assert.throws(()=>validate({...design,background:{...background,opacity:101}}));
  assert.throws(()=>validate({...design,background:{...background,png:'http://example.org'}}));
  assert.throws(()=>validate({...design,background:{...background,fit:'invalid'}}));
});
