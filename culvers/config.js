// Culver's team map settings. Everything here is safe to be public:
// the Supabase "anon" key only works together with the database's row-level security rules.
window.CULVERS_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR-ANON-KEY',
  // a click this close (meters) to an existing ping opens that ping instead of offering a new one
  pingRadius: 60
};
