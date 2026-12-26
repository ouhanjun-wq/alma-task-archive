// In-process numeric projection for the active, authorized HUD. Never retain text.
export interface MeterBase {
    total: number | null;
    cost: number | null;
    outputPrice: number | null;
    generating: boolean;
    breakdown?: {model:string; total:number; current:boolean;cost?:number|null}[];
    settledIds?:string[]; // internal only, never forwarded
    included: boolean;
}
export type Reading = {
    threadId: string; seq: number; at: number; total: number | null;
    confirmed: number | null; pending: number; rate: number | null;
    cost: number | null; included: boolean; estimated: boolean;
    partial: boolean; state: 'streaming' | 'waiting' | 'idle' | 'settling';
};
type Reader = (id:string, model?:string) => MeterBase | undefined;
type Subscriber = { allowed:()=>boolean; publish:(v:Reading|null)=>void };
type Point = { at:number; count:number };
function valid(x:unknown): x is number {
    return typeof x==='number' && Number.isFinite(x) && x>=0;
}
// Quarter-token units avoid counting one token for every small transport chunk.
function estimate(text:unknown) {
    if (typeof text!=='string') return 0;
    let units=0;
    for (const c of text) units+=c.codePointAt(0)!>127?4:1;
    return units;
}
export class HudLiveMeter {
    // A context gauge is a point-in-time observation, never the cumulative usage ledger.
    private readonly gauges=new Map<string,{occupied:number;capacity:number;measuredAt:number}>();
    private owner?: (parent:string,id:string)=>boolean;
    setOwner(fn:(parent:string,id:string)=>boolean){this.owner=fn}
    gauge(parent:string,id:string){
        if(!this.sub?.allowed() || !this.base || !parent || this.active!==parent)return;
        const row=this.gauges.get(id);
        if(!row||Date.now()-row.measuredAt>60000||Date.now()<row.measuredAt)return;
        if(id!==parent && !this.owner?.(parent,id))return;
        return {...row};
    }
    private reader?:Reader;
    private sub?:Subscriber;
    private active='';
    private base?:MeterBase;
    private running=false;
    private since=0;
    private last=0;
    
    private msg='';
    private epoch='';
    private seq=0;
    private serial=0;
    private units=0;
    private measured:number|null=null;
    private partial=false;
    private samples:Point[]=[];
    private timer?:ReturnType<typeof setInterval>;
    private finishTimer?:ReturnType<typeof setTimeout>;
    private prior='';
    private stopped=false;
    // Never retain text or billing data across chats. Keep only bounded replay guards.
    private readonly finished=new Map<string,Set<string>>();
    private oldIds=new Set<string>();
    private remember(id:string){
        this.oldIds.add(id);
        if(this.oldIds.size>64)this.oldIds.delete(this.oldIds.values().next().value!);
    }
    configure(reader:Reader) { this.reader=reader; this.select(this.active,true); }
    subscribe(sub:Subscriber,id:string|null) {
        this.sub=sub;
        this.select(id,true);
        return {dispose:()=>{if(this.sub===sub){this.sub=undefined;this.gauges.clear();this.clear();this.base=undefined;this.finished.clear();this.oldIds.clear();this.active=''}}};
    }
    private clear(){
        clearInterval(this.timer); clearTimeout(this.finishTimer);
        this.timer=undefined; this.finishTimer=undefined;
        this.msg='';this.epoch='';this.seq=0;this.units=0;this.last=0;
        this.samples=[];this.measured=null;this.since=Date.now();this.partial=false;
        this.running=false;this.prior='';
    }
    private read(model?:string) {
        try {return this.sub?.allowed() && this.active ? this.reader?.(this.active,model) : undefined}
        catch {return undefined}
    }
    private revoke(){
        this.gauges.clear();this.clear();this.base=undefined;this.finished.delete(this.active);this.oldIds.clear();
        try {this.sub?.publish(null)} catch {}
    }
    select(id:string|null, force=false){
        if(!this.sub?.allowed()){
            this.finished.clear();this.active=id||'';this.revoke();return;
        }
        if(!force && this.active===(id||'') && this.base)return;
        const same=!!id && id===this.active;
        if(!same)this.gauges.clear();
        this.active=id||'';
        const fresh=this.read();
        // An exact same-turn resubscription must preserve seq/epoch and unconfirmed output.
        if(same && fresh?.generating && this.running && this.msg &&
            fresh.total===this.base?.total && !fresh.settledIds?.includes(this.msg)){
            this.base=fresh;this.prior='';this.emit();return;
        }
        this.clear();this.stopped=false;
        this.oldIds=this.finished.get(this.active)??new Set<string>();
        this.finished.delete(this.active);
        this.finished.set(this.active,this.oldIds);
        if(this.finished.size>32)this.finished.delete(this.finished.keys().next().value!);
        this.base=fresh;
        for(const mid of fresh?.settledIds||[])this.remember(mid);
        if(!this.base){this.revoke();return}
        this.running=this.base.generating;
        this.partial=this.running;
        this.emit();
    }
    private emit(settling=false){
        if(!this.base || !this.sub)return;
        if(!this.sub.allowed()){this.finished.clear();this.revoke();return}
        const now=Date.now(),base=this.base;
        const fresh=this.running && this.last>0 && now-this.last<2000;
        const pending=this.measured??Math.round(this.units/4);
        const total=base.total===null ? null : base.total+pending;
        const estimated=this.measured===null && pending>0;
        while(this.samples.length && this.samples[0].at<=now-2000)this.samples.shift();
        const elapsed=Math.min(2000,now-this.since);
        const rate=!fresh||elapsed<400 ? null :
            Math.round(this.samples.reduce((n,s)=>n+s.count,0)*10000/elapsed)/10;
        const cost=base.cost===null || (pending>0 && !valid(base.outputPrice)) ? null :
            base.cost+pending*(base.outputPrice??0)/1000000;
        const value={threadId:this.active,windowUsage:this.gauge(this.active,this.active),total,confirmed:base.total,rate,pending,cost,estimated,breakdown:base.breakdown,
            partial:this.partial,included:base.included,
            state:settling?'settling' as const:this.running?(fresh?'streaming' as const:'waiting' as const):'idle' as const};
        const sig=JSON.stringify(value);
        if(sig!==this.prior || fresh){
            this.prior=sig;
            try{this.sub.publish({...value,seq:++this.serial,at:now})}catch{}
        }
        if(!fresh && this.timer){clearInterval(this.timer);this.timer=undefined}
    }
    private add(amount:number){
        if(!(amount>0))return;
        const now=Date.now();
        if(!this.last||now-this.last>=2000){this.since=now;this.samples=[]}
        this.last=now;
        const prev=this.samples[this.samples.length-1];
        if(prev && now-prev.at<50)prev.count+=amount;
        else this.samples.push({at:now,count:amount});
        if(!this.timer){
            this.timer=setInterval(()=>this.emit(),250);
            this.emit();
        }
    }
    // Both native Go bridge frames and Node turns use the same thread sync path.
    event(type:string,data:any){
        if(!this.sub || !this.active || !this.base || !data)return;
        if(!this.sub.allowed()){this.finished.clear();this.revoke();return}
        const id=type==='thread_generating'||type==='thread_updated'||type==='thread_deleted'?data.id:data.threadId;
        if(type==='thread_deleted'||type==='thread_updated'||type==='context_compaction_started'||
           (type==='thread_generating'&&data.isGenerating===true))this.gauges.delete(id);
        if(type==='context_usage_update'){
            if(typeof id!=='string'||!id||id.length>160)return;
            if(id!==this.active && !this.owner?.(this.active,id))return;
            const capacity=data.contextWindow,occupied=data.totalTokens;
            this.gauges.delete(id);
            if(Number.isSafeInteger(capacity)&&capacity>0&&Number.isSafeInteger(occupied)&&occupied>=0){
                this.gauges.set(id,{capacity,occupied,measuredAt:Date.now()});
                if(this.gauges.size>32)this.gauges.delete(this.gauges.keys().next().value!);
            }
            if(id===this.active)this.emit();
            return;
        }
        if(id!==this.active){
            // Only remember completion IDs for previously approved chats.
            const previous=this.finished.get(id);
            if(previous && (type==='thread_deleted'||data.isIncognito||data.metadata?.isolated||data.metadata?.leadParentId)){
                this.finished.delete(id);
            }else if(previous && type==='generation_completed' && typeof data.assistantMessageId==='string'){
                previous.add(data.assistantMessageId);
                if(previous.size>64)previous.delete(previous.values().next().value!);
            }
            return;
        }
        if(!this.sub.allowed()||type==='thread_deleted'){this.revoke();return}
        if(type==='thread_updated'){
            if(data.isIncognito || data.metadata?.isolated || data.metadata?.leadParentId)this.revoke();
            return;
        }
        if(type==='thread_generating' && data.isGenerating===true){
            if(this.running && this.msg)return;
            this.clear();this.base=this.read(data.model);
            if(!this.base){this.revoke();return}
            for(const mid of this.base.settledIds||[])this.remember(mid);
            this.running=true;this.stopped=false;
            this.emit();return;
        }
        if(type==='generation_completed'||type==='generation_error'||type==='generation_stopped'||
            (type==='thread_generating'&&data.isGenerating===false)){
            if(data.assistantMessageId && (this.oldIds.has(data.assistantMessageId) || this.msg && this.msg!==data.assistantMessageId))return;
            const m=this.msg||data.assistantMessageId;
            if(typeof m==='string'&&m)this.remember(m);
            if(this.stopped && type!=='generation_completed')return;
            const before=this.base.total,hadOutput=this.units>0||!!this.measured;
            const usage=type==='generation_completed' && this.msg && this.msg===data.assistantMessageId ? data.usage : undefined;
            const receipt=usage?.totalTokens??(valid(usage?.inputTokens)&&valid(usage?.outputTokens)?usage.inputTokens+usage.outputTokens:null);
            const priorOutput=this.measured??Math.round(this.units/4);
            this.clear();this.stopped=true;
            // A completion may precede its durable row. Replace the estimate, never add it twice.
            const settle=()=>{
                this.base=this.read();
                if(!this.base){this.revoke();return}
                this.units=0;
                if(this.base.total===before && valid(receipt) && before!==null){
                    this.base={...this.base,total:before+receipt,cost:null,included:false};
                    this.emit();
                }else if(this.base.total===before && hadOutput){
                    this.units=priorOutput*4;
                    this.emit(true);
                }else this.emit();
            };
            settle();
            this.finishTimer=setTimeout(settle,1200);
            return;
        }
        if(type==='message_updated' && !this.running && data.metadata?.usage){
            this.base=this.read();this.units=0;if(!this.base)this.revoke();else this.emit();
            return;
        }
        if(type!=='message_delta'||this.stopped||!Array.isArray(data.deltas))return;
        const mid=data.messageId;
        if(typeof mid!=='string'||!mid||mid.startsWith('subagent-')||this.oldIds.has(mid))return;
        if(!this.running || (this.msg && this.msg!==mid))return;
        for(const part of data.deltas){
            if(!part || (part.threadId && part.threadId!==id) || (part.messageId && part.messageId!==mid) ||
                !Number.isSafeInteger(part.seq)||part.seq<=0)continue;
            const kind=part.type==='part_add'?part.part?.type:part.type==='text_append'?part.partType:null;
            const text=kind==='text'||kind==='reasoning'||(part.type==='text_append' && !kind);
            const actual=part.type==='metadata_update'?part.metadata?.usage?.outputTokens:null;
            if(!text && !valid(actual))continue;
            const epoch=String(part.streamEpoch||'');
            if(this.epoch && epoch && epoch!==this.epoch)continue;
            if(part.seq<=this.seq)continue;
            this.msg=mid;this.epoch=epoch||this.epoch;this.seq=part.seq;
            if(valid(actual)){
                if(this.measured===null){
                    this.samples=[];this.since=Date.now();this.measured=actual;this.last=0;this.emit()
                }
                else if(actual>this.measured){const n=actual-this.measured;this.measured=actual;this.add(n)}
            }else{
                if(this.measured!==null){
                    // Some providers emit a count at step boundaries only.
                    this.units=this.measured*4;this.measured=null;this.samples=[];this.last=0;
                    clearInterval(this.timer);this.timer=undefined;
                }
                const n=estimate(part.type==='part_add'?part.part.text:part.text);
                this.units+=n;this.add(n/4);
            }
        }
    }
}
export const hudLiveMeter=new HudLiveMeter();
