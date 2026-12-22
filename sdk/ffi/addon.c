#include <node_api.h>
#include "hfz.h"

static napi_value frame(napi_env env, napi_callback_info info){
    size_t argc=3,len=0;
    napi_value args[3],out;
    uint32_t index;
    void *input,*dst;
    bool buffer=false;
    if(napi_get_cb_info(env,info,&argc,args,NULL,NULL)!=napi_ok || argc!=2 ||
       napi_is_buffer(env,args[0],&buffer)!=napi_ok || !buffer ||
       napi_get_buffer_info(env,args[0],&input,&len)!=napi_ok || len<16 ||
       napi_get_value_uint32(env,args[1],&index)!=napi_ok){
        napi_throw_type_error(env,NULL,"Expected (HFZ1 Buffer, index)");return NULL;
    }
    const uint8_t *p=input;
    uint32_t w=p[4]+(p[5]<<8),h=p[8]+(p[9]<<8);
    size_t capacity=(size_t)w*h*4;
    if(!capacity||w>8192||h>8192||p[6]||p[7]||p[10]||p[11]||
       napi_create_buffer(env,capacity,&dst,&out)!=napi_ok||
       hfz_frame(input,len,index,dst,capacity)!=(ptrdiff_t)capacity){
        napi_throw_error(env,NULL,"Invalid stream or frame number");return NULL;
    }
    return out;
}
static napi_value init(napi_env env,napi_value exports){
    napi_value fn;
    napi_create_function(env,"frame",NAPI_AUTO_LENGTH,frame,NULL,&fn);
    napi_set_named_property(env,exports,"frame",fn);
    return exports;
}
NAPI_MODULE(hfz,init)
