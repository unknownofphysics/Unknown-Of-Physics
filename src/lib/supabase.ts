import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://vovrauqyiasxftuhhusy.supabase.co';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZvdnJhdXF5aWFzeGZ0dWhodXN5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg5MTQ2MDgsImV4cCI6MjA5NDQ5MDYwOH0.9aJPZzwCpU763YSjSBFf1-VJ84j69fQZDEvSrEOWq7E';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

export const signInWithGoogle = async () => {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin,
    },
  });
  if (error) throw error;
  return data;
};

export const logout = () => supabase.auth.signOut();
