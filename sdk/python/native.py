from ctypes import CDLL, c_ssize_t, c_void_p, c_uint32, c_size_t, create_string_buffer
from pathlib import Path
from struct import unpack_from
import sys
lib=CDLL(str(Path(__file__).resolve().parents[2]/'build'/('libhfz_native.dylib' if sys.platform=='darwin' else 'libhfz_native.so')))
lib.hfz_frame.argtypes=[c_void_p,c_size_t,c_uint32,c_void_p,c_size_t]
lib.hfz_frame.restype=c_ssize_t
def frame(data:bytes,index:int):
    magic,w,h,count=unpack_from('<4sIII',data)
    if magic!=b'HFZ1' or not 0<=index<count or not 1<=w<=8192 or not 1<=h<=8192:
        raise ValueError("Invalid stream or frame")
    out=create_string_buffer(4*w*h)
    if lib.hfz_frame(data,len(data),index,out,len(out))!=len(out):
        raise ValueError("Replay failed")
    return out.raw
