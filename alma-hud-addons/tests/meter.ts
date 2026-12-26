// Run from the isolated build, after copying this file to the build root.
import assert from 'node:assert/strict'
import { HudLiveMeter } from './alma/electron/plugins/hudLiveUsage'
import { UsageTrend } from './hud-suite/bridge/usageTrend'
import { RealtimeAggregator } from './hud-suite/bridge/realtimeAggregator'

const aggregator:any=Object.create(RealtimeAggregator.prototype)
aggregator.config={maskEmails:true}
aggregator.speedMap=new Map()
const quota=(vendor:string,value:number)=>({vendor,metrics:{replyRate:{tokensPerSecond:value}}})
function read(quotas:unknown[]){
    aggregator.lastSnapshot={quotas}
    return aggregator.speedForSession('alma:sample',true,'deepseek')
}
assert.equal(read([]).value,null)
assert.equal(read([quota('other',12)]).value,null)
assert.equal(read([quota('deepseek',12)]).basis,'窗口均速')
assert.equal(read([quota('deepseek',12),quota('deepseek',22)]).value,null)
aggregator.speedMap.set('alma:sample',{lastSpeed:18,lastSpeedAt:Date.now()})
assert.equal(read([quota('deepseek',12)]).value,18)
const trend=new UsageTrend()
const meter=new HudLiveMeter()
let frame:any, total=8250
meter.configure(id=>id==='sample'?{total,cost:null,outputPrice:null,generating:total===8250,included:false}:undefined)
const sub=meter.subscribe({allowed:()=>true,publish:x=>{frame=trend.source(x)}},'sample')
const graph={nodes:[{id:'alma:sample',modelName:'test',host:'deepseek',status:'running',tokens:{total:10100}}]}
try {
    frame=trend.workbench(graph,'sample')
    assert.equal(frame.total,8250)
    const delta={threadId:'sample',messageId:'fixture',deltas:[{type:'text_append',partType:'text',text:'示例',seq:1}]}
    meter.event('message_delta',delta)
    meter.event('message_delta',delta)
    await new Promise(r=>setTimeout(r,650))
    assert.equal(frame.total,8252)
    assert(frame.estimate>0 && frame.rate===null)
    assert.equal(frame.history.at(-1).total,8252)
    assert(!JSON.stringify(frame).includes('示例'))
    total=8300
    meter.event('generation_completed',{threadId:'sample',assistantMessageId:'fixture',usage:{totalTokens:50}})
    await new Promise(r=>setTimeout(r,1350))
    assert.equal(frame.total,8300)
    assert(!frame.estimated && !frame.pending)
    assert.equal(trend.workbench(graph,'sample').total,8300)
    meter.event('thread_updated',{id:'sample',isIncognito:true})
    assert.equal(frame,null)
    assert.equal(trend.workbench(graph,'sample'),undefined)
    console.log('PASS meter, settlement, channel and privacy')
} finally { sub.dispose() }
