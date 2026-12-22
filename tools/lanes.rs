// Stable Rust fallback, same eight-lane operations as Rattle core::simd.
#[derive(Clone, Copy)]
pub struct Vector<T>([T; 8]);
pub type Lanes = Vector<f32>;
pub type Levels = Vector<i32>;
impl<T: Copy> Vector<T> {
    pub fn from_slice(input: &[T]) -> Self {
        Self(input[..8].try_into().unwrap())
    }
    pub fn to_array(self) -> [T; 8] {
        self.0
    }
}
impl Vector<f32> {
    pub fn copy_to_slice(self, out: &mut [f32]) {
        out[..8].copy_from_slice(&self.0)
    }
}
macro_rules! binary {
    ($trait:ident,$name:ident,$op:tt)=>{
        impl<T:Copy+std::ops::$trait<Output=T>> std::ops::$trait for Vector<T>{
            type Output=Self;
            fn $name(self,other:Self)->Self{Self(std::array::from_fn(|i|self.0[i] $op other.0[i]))}
        }
    }
}
binary!(Add,add,+);
binary!(Sub,sub,-);
binary!(Mul,mul,*);
