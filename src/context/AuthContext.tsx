import React, { createContext, useContext, useState } from 'react';
import { getLocalDeviceId } from '../services/LocalDeviceStorage';

interface LocalDeviceContextType {
  user: null;
  uid: string;
  loading: boolean;
}

const AuthContext = createContext<LocalDeviceContextType>({
  user: null,
  uid: 'device_local',
  loading: false
});

/**
 * Local-first device context (no login or signup required).
 * Every user's memories, chats, reminders, and settings stay strictly on their own device.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [deviceId] = useState<string>(() => getLocalDeviceId());

  return (
    <AuthContext.Provider
      value={{
        user: null,
        uid: deviceId,
        loading: false
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
