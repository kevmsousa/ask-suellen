// base relativa: funciona em https://usuario.github.io/nome-do-repositorio/
// fs.allow: permite importar ../shared no modo de desenvolvimento.
export default { base: './', server: { fs: { allow: ['..'] } } };
