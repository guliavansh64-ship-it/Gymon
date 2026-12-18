package ch.duartesantos.opengym;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import androidx.activity.result.ActivityResult;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import androidx.credentials.exceptions.domerrors.DomError;
import androidx.credentials.exceptions.domerrors.InvalidStateError;
import androidx.credentials.exceptions.domerrors.SecurityError;
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException;
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECPoint;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "GymPasskey")
public class PasskeyPlugin extends Plugin {

    private static final String PREFS_NAME = "gymon_local_passkeys_v1";
    private static final String PREFS_KEY_CREDENTIALS = "credentials";
    private static final String KEY_ALIAS_PREFIX = "gymon_passkey_";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final char[] B64U_ALPHABET =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".toCharArray();

    private interface VerificationResult {
        void onVerified(boolean userVerified);
    }

    private VerificationResult pendingKeyguardCallback;

    @PluginMethod
    public void prompt(PluginCall call) {
        JSObject options = call.getObject("options");
        if (options == null) {
            call.reject("Missing passkey options");
            return;
        }
        final boolean create = Boolean.TRUE.equals(call.getBoolean("create"));
        final JSONObject normalized;
        try {
            normalized = prepareOptions(new JSONObject(options.toString()), create);
        } catch (Exception e) {
            call.reject("Invalid passkey options");
            return;
        }
        final String rpId = extractRpId(normalized, create);
        final String requestJson = normalized.toString();
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            call.reject("Activity unavailable");
            return;
        }
        if (isLoopbackRp(rpId)) {
            activity.runOnUiThread(() -> promptWithLocalKeystore(activity, call, normalized, create, rpId));
            return;
        }
        activity.runOnUiThread(() -> promptWithCredentialManager(activity, call, requestJson, create, rpId));
    }

    private void promptWithCredentialManager(
        Activity activity,
        PluginCall call,
        String requestJson,
        boolean create,
        String rpId
    ) {
        try {
            CredentialManager manager = CredentialManager.create(activity);
            if (create) {
                manager.createCredentialAsync(
                    activity,
                    new CreatePublicKeyCredentialRequest(requestJson),
                    null,
                    activity::runOnUiThread,
                    new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                        @Override
                        public void onResult(CreateCredentialResponse response) {
                            if (response instanceof CreatePublicKeyCredentialResponse) {
                                resolve(call, ((CreatePublicKeyCredentialResponse) response).getRegistrationResponseJson());
                            } else {
                                call.reject("No passkey was returned", "passkey");
                            }
                        }

                        @Override
                        public void onError(CreateCredentialException error) {
                            boolean cancelled = error instanceof CreateCredentialCancellationException;
                            if (cancelled) {
                                reject(call, "Your passkey could not be confirmed.", "cancelled");
                                return;
                            }
                            boolean securityError = false;
                            if (error instanceof CreatePublicKeyCredentialDomException) {
                                DomError domError = ((CreatePublicKeyCredentialDomException) error).getDomError();
                                if (domError instanceof InvalidStateError) {
                                    reject(call, "This device already has a passkey for this profile.", "invalid-state");
                                    return;
                                }
                                securityError = domError instanceof SecurityError;
                            }
                            reject(call, formatCredentialError(error.getMessage(), rpId, securityError, false), "passkey");
                        }
                    }
                );
            } else {
                GetCredentialRequest request = new GetCredentialRequest.Builder()
                    .addCredentialOption(new GetPublicKeyCredentialOption(requestJson))
                    .build();
                manager.getCredentialAsync(
                    activity,
                    request,
                    null,
                    activity::runOnUiThread,
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override
                        public void onResult(GetCredentialResponse response) {
                            if (response.getCredential() instanceof PublicKeyCredential) {
                                resolve(call, ((PublicKeyCredential) response.getCredential()).getAuthenticationResponseJson());
                            } else {
                                call.reject("No passkey was returned", "passkey");
                            }
                        }

                        @Override
                        public void onError(GetCredentialException error) {
                            boolean cancelled = error instanceof GetCredentialCancellationException;
                            if (cancelled) {
                                reject(call, "Your passkey could not be confirmed.", "cancelled");
                                return;
                            }
                            boolean noCred = error instanceof NoCredentialException;
                            boolean securityError = error instanceof GetPublicKeyCredentialDomException
                                && ((GetPublicKeyCredentialDomException) error).getDomError() instanceof SecurityError;
                            reject(
                                call,
                                formatCredentialError(error.getMessage(), rpId, securityError, noCred),
                                noCred ? "no-credential" : "passkey"
                            );
                        }
                    }
                );
            }
        } catch (RuntimeException error) {
            reject(call, formatCredentialError(error.getMessage(), rpId, false, false), "passkey");
        }
    }

    private void promptWithLocalKeystore(
        Activity activity,
        PluginCall call,
        JSONObject options,
        boolean create,
        String rpId
    ) {
        if (create) {
            handleLocalCreate(activity, call, options, rpId);
        } else {
            handleLocalGet(activity, call, options, rpId);
        }
    }

    private void handleLocalCreate(Activity activity, PluginCall call, JSONObject options, String rpId) {
        String challenge = options.optString("challenge", "").trim();
        if (challenge.isEmpty()) {
            reject(call, "Missing passkey challenge.", "passkey");
            return;
        }
        Set<String> excludedIds = extractCredentialIds(options.optJSONArray("excludeCredentials"));
        List<JSONObject> existing = loadLocalCredentials();
        if (!excludedIds.isEmpty()) {
            for (JSONObject entry : existing) {
                String entryId = entry.optString("id", "");
                if (rpId.equalsIgnoreCase(entry.optString("rpId", ""))
                    && excludedIds.contains(entryId)
                    && keystoreEntryExists(entry.optString("alias", ""))) {
                    reject(call, "This device already has a passkey for this profile.", "invalid-state");
                    return;
                }
            }
        }
        JSONObject userObj = options.optJSONObject("user");
        final String userId = userObj != null ? userObj.optString("id", "") : "";
        final String userName = userObj != null ? userObj.optString("name", "") : "";
        final String displayName = userObj != null ? userObj.optString("displayName", userName) : userName;
        JSONObject authSel = options.optJSONObject("authenticatorSelection");
        boolean requireUv = authSel != null && "required".equalsIgnoreCase(authSel.optString("userVerification", ""));
        String title = displayName.isEmpty() ? "Create passkey for GymOn" : "Create passkey for " + displayName;

        verifyDevicePresence(activity, call, title, requireUv, userVerified -> {
            try {
                byte[] credId = new byte[32];
                new SecureRandom().nextBytes(credId);
                String credIdB64u = b64uEncode(credId);
                String alias = KEY_ALIAS_PREFIX + credIdB64u;

                KeyPairGenerator generator = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_EC,
                    ANDROID_KEYSTORE
                );
                KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build();
                generator.initialize(spec);
                KeyPair pair = generator.generateKeyPair();
                ECPublicKey publicKey = (ECPublicKey) pair.getPublic();

                JSONObject record = new JSONObject();
                record.put("id", credIdB64u);
                record.put("alias", alias);
                record.put("rpId", rpId);
                record.put("userId", userId);
                record.put("userName", userName);
                record.put("displayName", displayName);
                record.put("signCount", 0L);
                record.put("createdAt", System.currentTimeMillis());

                List<JSONObject> updated = loadLocalCredentials();
                updated.add(record);
                saveLocalCredentials(updated);

                String responseJson = buildRegistrationResponse(
                    rpId,
                    challenge,
                    credId,
                    publicKey,
                    userVerified
                );
                resolve(call, responseJson);
            } catch (Exception e) {
                reject(call, e.getMessage(), "passkey");
            }
        });
    }

    private void handleLocalGet(Activity activity, PluginCall call, JSONObject options, String rpId) {
        String challenge = options.optString("challenge", "").trim();
        if (challenge.isEmpty()) {
            reject(call, "Missing passkey challenge.", "passkey");
            return;
        }
        Set<String> allowedIds = extractCredentialIds(options.optJSONArray("allowCredentials"));
        List<JSONObject> all = loadLocalCredentials();
        List<JSONObject> live = new ArrayList<>();
        List<JSONObject> matches = new ArrayList<>();
        boolean pruned = false;

        for (JSONObject entry : all) {
            String alias = entry.optString("alias", "");
            if (!keystoreEntryExists(alias)) {
                pruned = true;
                continue;
            }
            live.add(entry);
            if (!rpId.equalsIgnoreCase(entry.optString("rpId", ""))) continue;
            if (!allowedIds.isEmpty() && !allowedIds.contains(entry.optString("id", ""))) continue;
            matches.add(entry);
        }
        if (pruned) {
            saveLocalCredentials(live);
        }
        if (matches.isEmpty()) {
            reject(call, formatCredentialError("No credentials", rpId, false, true), "no-credential");
            return;
        }
        boolean requireUv = "required".equalsIgnoreCase(options.optString("userVerification", ""));
        if (matches.size() == 1) {
            completeLocalAssertion(activity, call, matches.get(0), rpId, challenge, requireUv);
            return;
        }
        String[] labels = new String[matches.size()];
        for (int index = 0; index < matches.size(); index++) {
            JSONObject item = matches.get(index);
            String label = item.optString("displayName", "").trim();
            if (label.isEmpty()) label = item.optString("userName", "").trim();
            if (label.isEmpty()) label = "GymOn passkey";
            labels[index] = label;
        }
        AlertDialog dialog = new AlertDialog.Builder(activity)
            .setTitle("Choose a passkey")
            .setItems(labels, (d, which) ->
                completeLocalAssertion(activity, call, matches.get(which), rpId, challenge, requireUv)
            )
            .setNegativeButton("Cancel", (d, which) ->
                reject(call, "Your passkey could not be confirmed.", "cancelled")
            )
            .setOnCancelListener(d ->
                reject(call, "Your passkey could not be confirmed.", "cancelled")
            )
            .create();
        dialog.show();
    }

    private void completeLocalAssertion(
        Activity activity,
        PluginCall call,
        JSONObject credentialRecord,
        String rpId,
        String challenge,
        boolean requireUv
    ) {
        String label = credentialRecord.optString("displayName", "").trim();
        if (label.isEmpty()) label = credentialRecord.optString("userName", "").trim();
        String title = label.isEmpty() ? "Sign in to GymOn" : "Sign in as " + label;

        verifyDevicePresence(activity, call, title, requireUv, userVerified -> {
            try {
                String alias = credentialRecord.optString("alias", "");
                KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
                ks.load(null);
                PrivateKey privateKey = (PrivateKey) ks.getKey(alias, null);
                if (privateKey == null) {
                    reject(call, formatCredentialError("No credentials", rpId, false, true), "no-credential");
                    return;
                }
                long nextCount = credentialRecord.optLong("signCount", 0L) + 1L;
                updateLocalSignCount(credentialRecord.optString("id", ""), nextCount);

                String responseJson = buildAuthenticationResponse(
                    rpId,
                    challenge,
                    credentialRecord.optString("id", ""),
                    credentialRecord.optString("userId", ""),
                    nextCount,
                    privateKey,
                    userVerified
                );
                resolve(call, responseJson);
            } catch (Exception e) {
                reject(call, e.getMessage(), "passkey");
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void verifyDevicePresence(
        Activity activity,
        PluginCall call,
        String title,
        boolean requireUv,
        VerificationResult onSuccess
    ) {
        KeyguardManager km = (KeyguardManager) activity.getSystemService(Context.KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) {
            if (requireUv) {
                reject(call, "Set a screen lock on this phone to confirm your passkey.", "passkey");
                return;
            }
            onSuccess.onVerified(false);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            BiometricPrompt.Builder builder = new BiometricPrompt.Builder(activity).setTitle(title);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setAllowedAuthenticators(
                    BiometricManager.Authenticators.BIOMETRIC_STRONG
                        | BiometricManager.Authenticators.BIOMETRIC_WEAK
                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL
                );
            } else {
                builder.setDeviceCredentialAllowed(true);
            }
            BiometricPrompt prompt = builder.build();
            prompt.authenticate(
                new CancellationSignal(),
                activity.getMainExecutor(),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        onSuccess.onVerified(true);
                    }

                    @Override
                    public void onAuthenticationFailed() {}

                    @Override
                    public void onAuthenticationError(int code, CharSequence message) {
                        switch (code) {
                            case BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED:
                            case BiometricPrompt.BIOMETRIC_ERROR_CANCELED:
                                reject(call, "Your passkey could not be confirmed.", "cancelled");
                                break;
                            case BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL:
                                if (requireUv) {
                                    reject(call, "Set a screen lock on this phone to confirm your passkey.", "passkey");
                                } else {
                                    onSuccess.onVerified(false);
                                }
                                break;
                            default:
                                reject(
                                    call,
                                    message != null ? message.toString() : "Your passkey could not be confirmed.",
                                    "passkey"
                                );
                        }
                    }
                }
            );
            return;
        }
        Intent intent = km.createConfirmDeviceCredentialIntent(title, null);
        if (intent == null) {
            if (requireUv) {
                reject(call, "Set a screen lock on this phone to confirm your passkey.", "passkey");
            } else {
                onSuccess.onVerified(false);
            }
            return;
        }
        pendingKeyguardCallback = onSuccess;
        startActivityForResult(call, intent, "localKeyguardResult");
    }

    @ActivityCallback
    private void localKeyguardResult(PluginCall call, ActivityResult result) {
        VerificationResult callback = pendingKeyguardCallback;
        pendingKeyguardCallback = null;
        if (call == null || callback == null) return;
        if (result != null && result.getResultCode() == Activity.RESULT_OK) {
            callback.onVerified(true);
        } else {
            reject(call, "Your passkey could not be confirmed.", "cancelled");
        }
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private List<JSONObject> loadLocalCredentials() {
        List<JSONObject> list = new ArrayList<>();
        String raw = prefs().getString(PREFS_KEY_CREDENTIALS, "[]");
        try {
            JSONArray array = new JSONArray(raw);
            for (int index = 0; index < array.length(); index++) {
                JSONObject item = array.optJSONObject(index);
                if (item != null && !item.optString("id", "").isEmpty()) {
                    list.add(item);
                }
            }
        } catch (Exception ignored) {
        }
        return list;
    }

    private void saveLocalCredentials(List<JSONObject> credentials) {
        JSONArray array = new JSONArray();
        for (JSONObject item : credentials) {
            array.put(item);
        }
        prefs().edit().putString(PREFS_KEY_CREDENTIALS, array.toString()).apply();
    }

    private void updateLocalSignCount(String credId, long nextCount) {
        List<JSONObject> credentials = loadLocalCredentials();
        for (JSONObject item : credentials) {
            if (credId.equals(item.optString("id", ""))) {
                try {
                    item.put("signCount", nextCount);
                } catch (Exception ignored) {
                }
                break;
            }
        }
        saveLocalCredentials(credentials);
    }

    private boolean keystoreEntryExists(String alias) {
        if (alias == null || alias.isEmpty()) return false;
        try {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            return ks.containsAlias(alias);
        } catch (Exception e) {
            return false;
        }
    }

    private static Set<String> extractCredentialIds(JSONArray list) {
        Set<String> ids = new HashSet<>();
        if (list == null) return ids;
        for (int index = 0; index < list.length(); index++) {
            JSONObject item = list.optJSONObject(index);
            if (item == null) continue;
            String id = item.optString("id", "").trim();
            if (!id.isEmpty()) ids.add(id);
        }
        return ids;
    }

    static String buildRegistrationResponse(
        String rpId,
        String challenge,
        byte[] credId,
        ECPublicKey publicKey,
        boolean userVerified
    ) throws Exception {
        String normalizedRpId = (rpId == null || rpId.trim().isEmpty()) ? "localhost" : rpId.trim();
        JSONObject clientData = new JSONObject();
        clientData.put("type", "webauthn.create");
        clientData.put("challenge", challenge);
        clientData.put("origin", "https://" + normalizedRpId);
        clientData.put("crossOrigin", false);
        byte[] clientDataBytes = clientData.toString().getBytes(StandardCharsets.UTF_8);

        byte[] coseKey = encodeCoseEc2PublicKey(publicKey);
        byte[] rpIdHash = sha256(normalizedRpId.getBytes(StandardCharsets.UTF_8));
        byte flags = (byte) (0x41 | (userVerified ? 0x04 : 0x00));

        ByteArrayOutputStream authDataOut = new ByteArrayOutputStream();
        authDataOut.write(rpIdHash);
        authDataOut.write(flags);
        writeUint32Be(authDataOut, 0L);
        authDataOut.write(new byte[16]);
        authDataOut.write((credId.length >> 8) & 0xFF);
        authDataOut.write(credId.length & 0xFF);
        authDataOut.write(credId);
        authDataOut.write(coseKey);
        byte[] authData = authDataOut.toByteArray();

        byte[] attestationObject = encodeNoneAttestationObject(authData);
        String credIdB64u = b64uEncode(credId);

        JSONObject response = new JSONObject();
        response.put("clientDataJSON", b64uEncode(clientDataBytes));
        response.put("attestationObject", b64uEncode(attestationObject));
        response.put("authenticatorData", b64uEncode(authData));
        byte[] spki = publicKey.getEncoded();
        if (spki != null && spki.length > 0) {
            response.put("publicKey", b64uEncode(spki));
        }
        response.put("publicKeyAlgorithm", -7);
        JSONArray transports = new JSONArray();
        transports.put("internal");
        response.put("transports", transports);

        JSONObject result = new JSONObject();
        result.put("id", credIdB64u);
        result.put("rawId", credIdB64u);
        result.put("type", "public-key");
        result.put("authenticatorAttachment", "platform");
        result.put("response", response);
        result.put("clientExtensionResults", new JSONObject());
        return result.toString();
    }

    static String buildAuthenticationResponse(
        String rpId,
        String challenge,
        String credIdB64u,
        String userHandleB64u,
        long signCount,
        PrivateKey privateKey,
        boolean userVerified
    ) throws Exception {
        String normalizedRpId = (rpId == null || rpId.trim().isEmpty()) ? "localhost" : rpId.trim();
        JSONObject clientData = new JSONObject();
        clientData.put("type", "webauthn.get");
        clientData.put("challenge", challenge);
        clientData.put("origin", "https://" + normalizedRpId);
        clientData.put("crossOrigin", false);
        byte[] clientDataBytes = clientData.toString().getBytes(StandardCharsets.UTF_8);

        byte[] rpIdHash = sha256(normalizedRpId.getBytes(StandardCharsets.UTF_8));
        byte flags = (byte) (0x01 | (userVerified ? 0x04 : 0x00));
        ByteArrayOutputStream authDataOut = new ByteArrayOutputStream();
        authDataOut.write(rpIdHash);
        authDataOut.write(flags);
        writeUint32Be(authDataOut, signCount);
        byte[] authData = authDataOut.toByteArray();

        byte[] clientDataHash = sha256(clientDataBytes);
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(privateKey);
        signer.update(authData);
        signer.update(clientDataHash);
        byte[] signatureBytes = signer.sign();

        JSONObject response = new JSONObject();
        response.put("clientDataJSON", b64uEncode(clientDataBytes));
        response.put("authenticatorData", b64uEncode(authData));
        response.put("signature", b64uEncode(signatureBytes));
        if (userHandleB64u != null && !userHandleB64u.isEmpty()) {
            response.put("userHandle", userHandleB64u);
        }

        JSONObject result = new JSONObject();
        result.put("id", credIdB64u);
        result.put("rawId", credIdB64u);
        result.put("type", "public-key");
        result.put("authenticatorAttachment", "platform");
        result.put("response", response);
        result.put("clientExtensionResults", new JSONObject());
        return result.toString();
    }

    static byte[] encodeCoseEc2PublicKey(ECPublicKey publicKey) {
        ECPoint point = publicKey.getW();
        byte[] coordX = toFixedLengthUnsigned(point.getAffineX(), 32);
        byte[] coordY = toFixedLengthUnsigned(point.getAffineY(), 32);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0xA5);
        out.write(0x01);
        out.write(0x02);
        out.write(0x03);
        out.write(0x26);
        out.write(0x20);
        out.write(0x01);
        out.write(0x21);
        writeCborBytes(out, coordX);
        out.write(0x22);
        writeCborBytes(out, coordY);
        return out.toByteArray();
    }

    static byte[] encodeNoneAttestationObject(byte[] authData) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0xA3);
        writeCborText(out, "fmt");
        writeCborText(out, "none");
        writeCborText(out, "attStmt");
        out.write(0xA0);
        writeCborText(out, "authData");
        writeCborBytes(out, authData);
        return out.toByteArray();
    }

    private static void writeCborText(ByteArrayOutputStream out, String text) {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        writeCborMajorLength(out, 3, bytes.length);
        out.write(bytes, 0, bytes.length);
    }

    private static void writeCborBytes(ByteArrayOutputStream out, byte[] bytes) {
        writeCborMajorLength(out, 2, bytes.length);
        out.write(bytes, 0, bytes.length);
    }

    private static void writeCborMajorLength(ByteArrayOutputStream out, int majorType, int length) {
        int prefix = majorType << 5;
        if (length < 24) {
            out.write(prefix | length);
        } else if (length < 256) {
            out.write(prefix | 24);
            out.write(length & 0xFF);
        } else {
            out.write(prefix | 25);
            out.write((length >> 8) & 0xFF);
            out.write(length & 0xFF);
        }
    }

    private static void writeUint32Be(ByteArrayOutputStream out, long value) {
        out.write((int) ((value >> 24) & 0xFF));
        out.write((int) ((value >> 16) & 0xFF));
        out.write((int) ((value >> 8) & 0xFF));
        out.write((int) (value & 0xFF));
    }

    private static byte[] toFixedLengthUnsigned(BigInteger value, int length) {
        byte[] raw = value.toByteArray();
        byte[] out = new byte[length];
        if (raw.length == length) {
            return raw;
        }
        if (raw.length > length) {
            int start = raw.length - length;
            System.arraycopy(raw, start, out, 0, length);
            return out;
        }
        System.arraycopy(raw, 0, out, length - raw.length, raw.length);
        return out;
    }

    private static byte[] sha256(byte[] input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        return digest.digest(input);
    }

    static String b64uEncode(byte[] input) {
        StringBuilder sb = new StringBuilder(((input.length + 2) / 3) * 4);
        int index = 0;
        while (index < input.length) {
            int b0 = input[index++] & 0xFF;
            int b1 = index < input.length ? (input[index++] & 0xFF) : -1;
            int b2 = index < input.length ? (input[index++] & 0xFF) : -1;
            sb.append(B64U_ALPHABET[b0 >> 2]);
            if (b1 < 0) {
                sb.append(B64U_ALPHABET[(b0 & 0x03) << 4]);
            } else if (b2 < 0) {
                sb.append(B64U_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]);
                sb.append(B64U_ALPHABET[(b1 & 0x0F) << 2]);
            } else {
                sb.append(B64U_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)]);
                sb.append(B64U_ALPHABET[((b1 & 0x0F) << 2) | (b2 >> 6)]);
                sb.append(B64U_ALPHABET[b2 & 0x3F]);
            }
        }
        return sb.toString();
    }

    static byte[] b64uDecode(String input) {
        int[] table = new int[128];
        Arrays.fill(table, -1);
        for (int index = 0; index < B64U_ALPHABET.length; index++) {
            table[B64U_ALPHABET[index]] = index;
        }
        table['+'] = 62;
        table['/'] = 63;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (int index = 0; index < input.length(); index++) {
            char ch = input.charAt(index);
            if (ch == '=' || ch == '\r' || ch == '\n' || ch == ' ') continue;
            if (ch >= 128 || table[ch] < 0) throw new IllegalArgumentException("Invalid base64url character");
            buffer = (buffer << 6) | table[ch];
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((buffer >> bits) & 0xFF);
            }
        }
        return out.toByteArray();
    }

    static JSONObject prepareOptions(JSONObject options, boolean create) throws Exception {
        JSONObject copy = new JSONObject(options.toString());
        if (create) {
            JSONObject rp = copy.optJSONObject("rp");
            if (rp == null) {
                rp = new JSONObject();
                copy.put("rp", rp);
            }
            if (rp.optString("name", "").trim().isEmpty()) {
                rp.put("name", "GymOn");
            }
            String rpId = rp.optString("id", "").trim();
            if (rpId.isEmpty() || "127.0.0.1".equals(rpId) || "[::1]".equals(rpId) || "::1".equals(rpId)) {
                rp.put("id", "localhost");
            }
        } else {
            String rpId = copy.optString("rpId", "").trim();
            if (rpId.isEmpty() || "127.0.0.1".equals(rpId) || "[::1]".equals(rpId) || "::1".equals(rpId)) {
                copy.put("rpId", "localhost");
            }
        }
        return copy;
    }

    static String extractRpId(JSONObject options, boolean create) {
        if (create) {
            JSONObject rp = options.optJSONObject("rp");
            return rp != null ? rp.optString("id", "").trim() : "";
        }
        return options.optString("rpId", "").trim();
    }

    static boolean isLoopbackRp(String rpId) {
        return rpId == null
            || rpId.trim().isEmpty()
            || "localhost".equalsIgnoreCase(rpId.trim())
            || "127.0.0.1".equals(rpId.trim())
            || "[::1]".equals(rpId.trim())
            || "::1".equals(rpId.trim());
    }

    static String formatCredentialError(String rawMessage, String rpId, boolean domError, boolean noCredential) {
        if (noCredential) {
            return "No saved passkeys were found in your phone’s password manager for " + (rpId == null || rpId.isEmpty() ? "GymOn" : rpId) + ".";
        }
        String lower = rawMessage == null ? "" : rawMessage.toLowerCase(Locale.US);
        boolean dalFailure = domError
            || lower.contains("cannot be validated")
            || lower.contains("assetlinks")
            || lower.contains("not privileged")
            || lower.contains("origin")
            || lower.contains("rp id");
        if (dalFailure && isLoopbackRp(rpId)) {
            return "Android’s in-app Google Password Manager requires a verified HTTPS domain with /.well-known/assetlinks.json (localhost cannot be verified). Connect an HTTPS server or sign in with a password.";
        }
        if (dalFailure && rpId != null && !rpId.isEmpty()) {
            return "Google Password Manager could not verify " + rpId + ". Make sure https://" + rpId + "/.well-known/assetlinks.json includes com.gymon.app and this APK’s SHA-256 fingerprint.";
        }
        if (rawMessage == null || rawMessage.trim().isEmpty()) {
            return "Your passkey could not be confirmed.";
        }
        return rawMessage.trim();
    }

    private void resolve(PluginCall call, String json) {
        JSObject response = new JSObject();
        response.put("json", json);
        call.resolve(response);
    }

    private void reject(PluginCall call, String message, String code) {
        call.reject(
            message == null || message.isEmpty() ? "Your passkey could not be confirmed." : message,
            code
        );
    }
}
