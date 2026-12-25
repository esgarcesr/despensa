// Datos del proyecto de Supabase "Despesa". Con ellos la app funciona en modo compartido.
// Si se dejan vacíos, la app funciona en "modo local" (solo en este navegador).
// La clave publicable está hecha para ir en la página: la seguridad la dan las reglas
// por fila de supabase/schema.sql. Nunca pegar aquí la clave "secret" ni "service_role".

export const SUPABASE_URL = 'https://zozhdgencnmguqlwuqyy.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_1XNe8_dLPRVBFgZrQW3qQQ_rmBgMJSb';

// Llave pública antigua (anon). También va en la página: solo deja llamar a la función "tienda",
// que además exige la sesión de un miembro.
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpvemhkZ2VuY25tZ3VxbHd1cXl5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgwNjIwMDksImV4cCI6MjExMzYzODAwOX0.qz6iKo4UCJzxUCqLz6piIh7zBEoEM-BxDe5Wmw9klyI';
