const {test}=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const f=require("../lib/finik");
const order=crypto.randomUUID();
test("early renewal preserves remaining days and repeated receipt adds nothing",async()=>{
 const {db,event,add}=fixture(), now=Date.now(), next=crypto.randomUUID();
 assert(await f.settle(db,event,now));
 add(next);
 const renewal={...event,transactionId:"second",fields:{paymentId:next}};
 assert(await f.settle(db,renewal,now+60000));
 assert(await f.settle(db,renewal,now+90000));
 assert.equal(await f.activeUntil(db,"owner"),now+60*86400000);
 assert.equal(await f.activeUntil(db,"other"),null);
});
function fixture(){
  const rows=new Map();
  const db={collection:()=>({doc:id=>({id,get:async()=>({data:()=>rows.get(id)})})}),
    runTransaction:fn=>fn({get:r=>r.get(),create:(r,v)=>{assert(!rows.has(r.id));rows.set(r.id,v)},
      update:(r,v)=>rows.set(r.id,{...rows.get(r.id),...v}),set:(r,v)=>rows.set(r.id,v),delete:r=>rows.delete(r.id)})};
  const event={fields:{paymentId:order},amount:499,status:"SUCCEEDED",transactionId:"t",data:{accountId:"a"}};
  function add(id){rows.set("order_"+crypto.createHash("sha256").update(id).digest("hex"),
    {order:id,uid:"owner",price:499,state:"pending",account:"a"});}
  add(order);
  return {db,rows,event,add};
}
test("validated event credits once and expires",async()=>{
 const {db,event,rows}=fixture(),now=Date.now();
 assert(await f.settle(db,event,now));
 assert(await f.settle(db,event,now+5000));
 assert(await f.active(db,"owner"));
 assert(!await f.active(db,"other"));
 const access=[...rows.values()].find(d=>d.until && !d.order);
 assert.equal(access.until,now+2592000000);
 access.until=now-1;
 assert(!await f.active(db,"owner"));
});
test("transaction reuse or different transaction for same order denied",async()=>{
 const {db,event,add}=fixture();
 assert(await f.settle(db,event,Date.now()));
 assert(!await f.settle(db,{...event,transactionId:"t2"},Date.now()));
 const id=crypto.randomUUID();add(id);
 assert(!await f.settle(db,{...event,fields:{paymentId:id}},Date.now()));
});
test("wrong amount, currency, recipient, order or status denied",async()=>{
 const {db,event}=fixture();
 for(const change of [{amount:1},{currency:"RUB"},{data:{}},{data:{accountId:"b"}},{fields:{}},{status:"failed"}])
   assert(!await f.settle(db,{...event,...change},Date.now()));
 assert(!await f.active(db,"owner"));
});
test("reject unsigned callbacks",()=>assert(!f.authentic({"x-api-timestamp":String(Date.now())},{},Date.now())));
test("create signed fixed price order and reuse link",async()=>{
 const {db}=fixture();
 const {privateKey,publicKey}=crypto.generateKeyPairSync("rsa",{modulusLength:2048});
 const env={FINIK_MODE:"standard",FINIK_API_KEY:"fake",FINIK_ACCOUNT_ID:"a",FINIK_PRIVATE_KEY:privateKey};
 let n=0;
 const send=async(url,req)=>{
   n++;const b=JSON.parse(req.body);
   assert.equal(b.Amount,499);assert.equal(b.Data.accountId,"a");
   assert(crypto.verify("sha256",f.canonical(new URL(url).host,"/v1/payment",req.headers,b),
     publicKey,Buffer.from(req.headers.signature,"base64")));
   return {status:302,headers:{get:()=>"https://pay.finik.kg/example"}};
 };
 for(let i=0;i<2;i++)assert.equal(await f.create(db,"owner",env,send),"https://pay.finik.kg/example");
 assert.equal(n,1);
});

test("test mode requires matching UID and an allowed price",()=>{
 const env={FINIK_MODE:"test",FINIK_TEST_UID:"tester"};
 assert.equal(f.quote("tester",env),10);
 assert.equal(f.quote("other",env),null);
 assert.equal(f.quote("tester",{FINIK_MODE:"test"}),null);
 assert.equal(f.quote("tester",{...env,FINIK_TEST_PRICE:"20"}),20);
 assert.equal(f.quote("tester",{...env,FINIK_TEST_PRICE:"1"}),null);
 assert.equal(f.quote("tester",{...env,FINIK_MODE:"standard"}),499);
});
for(const amount of [10,20]) test("fixed test order "+amount+" settles only for its own price",async()=>{
 const {db}=fixture();
 const env={FINIK_MODE:"test",FINIK_TEST_PRICE:String(amount),FINIK_TEST_UID:"tester",
   FINIK_API_KEY:"fake",FINIK_ACCOUNT_ID:"a",FINIK_PRIVATE_KEY:crypto.generateKeyPairSync("rsa",{modulusLength:2048}).privateKey};
 let id;
 const send=async(_,req)=>{
   const b=JSON.parse(req.body);
   assert.equal(b.Amount,amount);
   id=b.PaymentId;
   return {status:302,headers:{get:()=>"https://pay.finik.kg/example"}};
 };
 await assert.rejects(f.create(db,"other",env,send));
 await f.create(db,"tester",env,send);
 const e={fields:{paymentId:id},amount,status:"succeeded",transactionId:"t",data:{accountId:"a"}};
 assert(!await f.settle(db,{...e,amount:499},Date.now()));
 assert(await f.settle(db,e,Date.now()));
 assert(await f.active(db,"tester"));
});
