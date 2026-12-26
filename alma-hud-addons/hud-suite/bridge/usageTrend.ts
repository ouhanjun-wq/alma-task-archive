// One in-memory view of the workbench's active graph. No timers, requests or persisted history.
type Tick = { at:number, rate:number|null, total:number|null, estimate:number|null };
type Row = { key:string, label:string, rate:number|null, total:number|null, estimated:boolean, speedEstimated:boolean, own:boolean };
const metric=(n:unknown):n is number=>typeof n==='number' && Number.isFinite(n) && n>=0;
export class UsageTrend {
    private id='';
    private graph:any;
    private ledger:any;
    private seq=Date.now()*1000; // monotone across normal plugin reloads
    private traces=new Map<string,Tick[]>();
    private sample(key:string,rate:number|null,total:number|null,now:number,estimate:number|null=null){
        const a=this.traces.get(key)||[];
        while(a.length && now-a[0].at>30000)a.shift();
        const end=a[a.length-1];
        const point={at:now,rate,total,estimate};
        if(!end || now-end.at>=500 || (end.rate===null)!==(rate===null) ||
           (end.estimate===null)!==(estimate===null))a.push(point);
        else if(a.length===1 && total!==end.total && now>end.at)a.push(point);
        else a[a.length-1]={...point,at:end.at};
        if(a.length>64)a.shift();
        this.traces.set(key,a);
        return a.slice();
    }
    select(id:string){
        if(id!==this.id){this.id=id;this.traces.clear();this.ledger=null;this.graph=null}
    }
    // The installed host already projects scoped numbers. Never read text or sum two totals.
    source(value:any,graph?:any){
        this.select(value?.threadId||'');
        if(!this.id)return null;
        if(graph)this.graph=graph;
        const {confirmed,breakdown,windowUsage,included,cost,state,at,partial,estimated}=value;
        const pending=metric(value.pending)?value.pending:0;
        const rate=metric(value.rate)?value.rate:null;
        this.ledger={confirmed,breakdown,windowUsage,included,cost,state,at,partial,estimated,
            pending,rate,total:metric(value.total)?value.total:null};
        return this.read();
    }
    workbench(graph:any,focusedId:string){
        if(!this.id || !graph || this.id!==focusedId)return;
        this.graph=graph;
        return this.read();
    }
    read(){
        if(!this.id)return null;
        const now=Date.now(), root='alma:'+this.id;
        const nodes:any[]=this.graph?.nodes||[];
        const main=nodes.find(n=>n.id===root);
        const active=this.ledger;
        if(!active && !main)return null;
        const measured=(n:any)=>n?.status==='running' && n.speed?.live===true &&
            n.speed.basis==='实时实测' && metric(n.speed.value) && metric(n.speed.sampledAt) &&
            now>=n.speed.sampledAt && now-n.speed.sampledAt<6500 ? n.speed.value:null;
        const current=active?.state==='streaming' && metric(active.at) &&
            now>=active.at && now-active.at<2200 && metric(active.rate) ? active.rate:null;
        const graphRate=active?.state==='idle'||active?.state==='settling'?null:measured(main);
        const rate=graphRate??(!active?.estimated?current:null);
        const windowRate=rate===null && main?.speed?.basis==='窗口均速' &&
            main.speed.live===false && metric(main.speed.value) ? main.speed.value:null;
        // An estimate is never a provider observation or a channel average.
        const estimate=rate===null && windowRate===null && active?.estimated?current:null;
        // Confirmed totals and pending output share the host ledger. A graph total
        // may include other windows or caches and must never override a receipt.
        const known=metric(active?.confirmed);
        const pending=active?.pending??0;
        const fromGraph=!known && pending===0 && metric(main?.tokens?.total);
        const total=known ? (active.total??active.confirmed) : fromGraph ? main.tokens.total : null;
        const provisional=pending>0 || fromGraph;
        const reading={...active,threadId:this.id,total,rate,estimate,windowRate,fromGraph,pending,
            estimated:fromGraph || (pending>0 && (!!active?.estimated || active?.state==='settling')),
            partial:provisional && !!active?.partial,measured:rate!==null,
            basis:graphRate!==null?'工作台实测':rate!==null?'宿主计数':windowRate!==null?'通道均':estimate!==null?'宿主估算':'缺样',
            state:rate!==null||estimate!==null?'streaming':active?.state==='settling'?'settling':
                  main?.status==='running'||active?.state==='waiting'||active?.state==='streaming'?'waiting':'idle'};
        const groups=new Map<string,Row>();
        const ids=new Set<string>();
        for(const n of nodes){
            const own=n.id===root;
            if(!own && n.directParent!==root)continue;
            if(ids.has(n.id))continue;
            ids.add(n.id);
            const label=String(n.modelName||n.shortModel||'型号待核实').replace(/ #\d+$/,'').slice(0,64);
            const key=JSON.stringify([own,n.host,label]);
            let r=groups.get(key);
            if(!r){
                r={key,label,rate:null,total:null,own,estimated:false,speedEstimated:false};
                groups.set(key,r);
            }
            const speed=own?reading.rate:measured(n);
            const count=own?reading.total:n.tokens?.total;
            if(metric(speed))r.rate=(r.rate??0)+speed;
            if(metric(count))r.total=(r.total??0)+count;
            if(own){
                r.estimated=!!reading.estimated||!!reading.partial;
                r.speedEstimated=!!reading.estimated&&!reading.measured;
            }
        }
        for(const k of this.traces.keys())if(k!=='chat'&&!groups.has(k))this.traces.delete(k);
        const models=Array.from(groups.values()).slice(0,32).map(row=>({
            ...row,history:this.sample(row.key,row.rate,row.total,now)
        }));
        return {...reading,seq:++this.seq,at:now,models,history:this.sample('chat',reading.rate,reading.total,now,estimate)};
    }
}
