import * as LocalAuthentication from "expo-local-authentication";

export interface BiometricAvailability {
  hasHardware: boolean;
  isEnrolled: boolean;
  canUseBiometrics: boolean;
}

/**
 * Optional local unlock helper. Biometrics NEVER replace backend JWT authentication.
 */
export async function checkBiometricAvailability(): Promise<BiometricAvailability> {
  const [hasHardware, isEnrolled] = await Promise.all([
    LocalAuthentication.hasHardwareAsync(),
    LocalAuthentication.isEnrolledAsync(),
  ]);
  return {
    hasHardware,
    isEnrolled,
    canUseBiometrics: hasHardware && isEnrolled,
  };
}

export async function promptBiometricUnlock(): Promise<boolean> {
  const availability = await checkBiometricAvailability();
  if (!availability.canUseBiometrics) {
    return true;
  }
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: "Unlock RupeeLedger",
    cancelLabel: "Cancel",
    fallbackLabel: "Use Device Passcode",
  });
  return result.success;
}
