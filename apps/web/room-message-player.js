// Unlock audio in the tap handler, before the authenticated synthesis request.
export class RoomMessagePlayer {
  constructor({room, messageId, fetchPart, isCurrent, createContext = () => new (window.AudioContext || window.webkitAudioContext)()}) {
    Object.assign(this,{room,messageId,fetchPart,isCurrent,createContext});
    this.controller=new AbortController();
  }
  async play() {
    try {
      this.context=this.createContext();
      if(this.context.state!=='running')await this.context.resume();
      let part=0;
      while(part!==null&&this.isCurrent()){
        const result=await this.fetchPart(part,this.controller.signal);
        if(!this.isCurrent())break;
        const encoded=result.audio?.data_base64;
        if(!['audio/mpeg','audio/wav'].includes(result.audio?.mime_type)||!encoded||encoded.length>2666668)
          throw Error('无法解码这段朗读音频。');
        const buffer=await this.context.decodeAudioData(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)).buffer);
        if(!this.isCurrent())break;
        const node=this.context.createBufferSource();
        node.buffer=buffer;
        node.connect(this.context.destination);
        this.node=node;
        await new Promise((resolve,reject)=>{
          this.finish=resolve;
          node.onended=resolve;
          try{node.start();}catch(error){reject(error);}
        });
        node.disconnect();
        this.node=null;
        this.finish=null;
        if(result.next_part!==null&&result.next_part!==part+1)throw Error('朗读分段无效。');
        part=result.next_part;
      }
    } finally { this.stop(); }
  }
  stop(){
    if(this.controller.signal.aborted)return;
    this.controller.abort();
    if(this.node){this.node.onended=null;this.node.stop();}
    this.finish?.();
    if(this.context&&this.context.state!=='closed')this.context.close().catch(()=>{});
  }
}
