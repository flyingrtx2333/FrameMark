import { computed, shallowRef, watch } from 'vue'
import { atlasCols, maskFrame, grainField, grainGrid, needsMasks } from '../../desktop/film-grade.mjs'

// SVG reads one small texture for both mattes. CSS mirrors the source video
// after filtering, so the atlas stays in camera (unmirrored) coordinates.
export function useGradeTextures(props) {
  const grade=computed(()=>props.post.grade)
  const tracking=computed(()=>needsMasks(grade.value) ? grade.value.track : null)
  const atlas=shallowRef(null)
  watch(()=>tracking.value?.url,async (url,previous,cleanup)=>{
    atlas.value=null
    if (!url) return
    let cancelled=false
    cleanup(()=>{cancelled=true})
    const {width,height,count}=tracking.value
    const cols=atlasCols(count)
    const picture=new Image()
    picture.src=url
    try {
      await picture.decode()
      if(cancelled || picture.naturalWidth!==cols*width || picture.naturalHeight!==height*Math.ceil(count/cols)) return
      const canvas=document.createElement('canvas')
      canvas.width=picture.naturalWidth
      canvas.height=picture.naturalHeight
      const ctx=canvas.getContext('2d')
      ctx.drawImage(picture,0,0)
      atlas.value=ctx.getImageData(0,0,canvas.width,canvas.height).data
    } catch {
      if(!cancelled) atlas.value=null
    }
  },{immediate:true})
  const mask=document.createElement('canvas')
  const tile=document.createElement('canvas')
  function texture(canvas,w,h,r,g,b) {
    if(canvas.width!==w || canvas.height!==h) {
      canvas.width=w
      canvas.height=h
    }
    const ctx=canvas.getContext('2d')
    const image=ctx.createImageData(w,h)
    for(let i=0;i<r.length;i++){
      image.data[i*4]=r[i]
      image.data[i*4+1]=g[i]
      image.data[i*4+2]=b?b[i]:0
      image.data[i*4+3]=255
    }
    ctx.putImageData(image,0,0)
    return canvas.toDataURL()
  }
  const matte=computed(()=>{
    const t=tracking.value
    if(!atlas.value || !t || t.source!==props.source) return
    const {width:w,height:h}=t
    const people=new Uint8Array(w*h),skin=new Uint8Array(w*h)
    maskFrame(t,atlas.value,props.sourceTime,false,people,skin)
    const {width,height,top=0,left=0}=props.area
    const scale=Math.min(width/w,height/h)
    return {src:texture(mask,w,h,people,skin),x:left+(width-scale*w)/2,y:top+(height-scale*h)/2,w:scale*w,h:scale*h}
  })
  const seed=computed(()=>Math.floor(props.sourceTime*24+1e-5))
  const grain=computed(()=>{
    const g=grade.value
    if(!g?.texture) return
    const {width,height}=props.area
    const [nx,ny]=grainGrid(g,width,height)
    const w=Math.max(2,Math.round(192*width/Math.max(width,height)))
    const h=Math.max(2,Math.round(192*height/Math.max(width,height)))
    const field=new Uint8Array(w*h)
    grainField(field,w,h,seed.value/24)
    return {src:texture(tile,w,h,field,field,field),w:width/nx,h:height/ny}
  })
  return {grade,matte,grain}
}
