// Culver's team map settings. Everything here is safe to be public:
// the Supabase publishable key only works together with the database's row-level security rules.
window.CULVERS_CONFIG = {
  supabaseUrl: 'https://xrkxznkkwybcosjpqrjv.supabase.co',
  supabaseAnonKey: 'sb_publishable_gD1kc_amhzvYtL2CwRBi_Q_xS4LtdXA',
  // a click this close (meters) to an existing ping opens that ping instead of offering a new one
  pingRadius: 60
};
