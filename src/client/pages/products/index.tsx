import ProductForm from './form'
import ProductList from './list'
import './products.css'

export default function Products({ id, path: _path }: { id?: string; path?: string }) {
  return id ? <ProductForm key={id} id={id} /> : <ProductList />
}
