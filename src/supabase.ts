import { createClient } from "@supabase/supabase-js"

// Mesma URL/chave pública (anon) já usada no app web do Nosso — não é
// segredo, é a mesma credencial que já vai embutida no bundle do site.
// Única fonte disso no projeto — health-check e polling importam daqui em
// vez de cada um declarar a própria cópia.
export const SUPABASE_URL = "https://bkqbjnmejhziepwlbcny.supabase.co"
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJrcWJqbm1lamh6aWVwd2xiY255Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQwNDk1NDAsImV4cCI6MjA5OTYyNTU0MH0.iDDWPkIP4eI6WQb6IQ6bvPb2zysaxfk2XxknVuq6TRc"

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
