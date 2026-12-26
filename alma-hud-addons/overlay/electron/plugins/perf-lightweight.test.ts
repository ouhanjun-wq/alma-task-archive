import {it,expect,vi} from 'vitest';
import {HudLiveMeter} from './hudLiveUsage';
import {statusBarManager} from './statusBarManager';
import {runForThread} from './hooks';

it('updates rate and cumulative usage and revokes on an unauthorized thread',()=>{
    vi.useFakeTimers();
    const meter=new HudLiveMeter();
    meter.configure(id=>id==='chat'?{total:100,cost:null,outputPrice:null,included:true,generating:true}:undefined);
    const publish=vi.fn();
    const sub=meter.subscribe({allowed:()=>true,publish},'chat');
    try {
        for(let seq=1;seq<=5;seq++){
            meter.event('message_delta',{threadId:'chat',messageId:'sample',
                deltas:[{seq,type:'metadata_update',metadata:{usage:{outputTokens:seq*10}}}]});
            vi.advanceTimersByTime(250);
        }
        const latest=publish.mock.calls.at(-1)![0];
        expect(latest.total).toBe(150);
        expect(latest.rate).toBeGreaterThan(0);
        meter.select('private');
        expect(publish.mock.calls.at(-1)![0]).toBe(null);
    }finally{sub.dispose();vi.useRealTimers()}
});

it('coalesces one frame of updates, preserving scope changes with identical text',async()=>{
    const item=statusBarManager.createItem('test',{id:'meter'});
    const spy=vi.spyOn(statusBarManager as any,'flushUpdate');
    try{
        runForThread('first',()=>{item.text='10 tok';item.show();item.tooltip='usage';item.show()});
        await Promise.resolve();
        expect(spy).toHaveBeenCalledTimes(1);
        runForThread('first',()=>{item.text='10 tok';item.tooltip='usage'});
        await Promise.resolve();
        expect(spy).toHaveBeenCalledTimes(1);
        runForThread('second',()=>{item.text='10 tok'});
        await Promise.resolve();
        expect(spy).toHaveBeenCalledTimes(2);
        expect(statusBarManager.getVisibleItems().find(i=>i.id==='test:meter')?.threadId).toBe('second');
    }finally{spy.mockRestore();item.dispose()}
});
