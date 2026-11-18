import { applyImageFilter } from '../utils/imageFilters.js'
self.onmessage=({data})=>{
  try{const result=applyImageFilter(data.image,data.id,data.parameters);self.postMessage({result},[result.data.buffer])}
  catch(error){self.postMessage({error:error.message})}
}
