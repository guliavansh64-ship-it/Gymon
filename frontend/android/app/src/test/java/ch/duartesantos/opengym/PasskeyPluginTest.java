package ch.duartesantos.opengym;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import org.json.JSONObject;
import org.junit.Test;

public class PasskeyPluginTest {
    @Test
    public void preparesCreateAndGetOptionsWithoutAlteringHttpsDomains() throws Exception {
        JSONObject localCreate = new JSONObject("{\"challenge\":\"abc\",\"rp\":{\"id\":\"127.0.0.1\",\"name\":\"\"},\"user\":{\"id\":\"dTE\"}}");
        JSONObject preparedLocal = PasskeyPlugin.prepareOptions(localCreate, true);
        assertEquals("localhost", preparedLocal.getJSONObject("rp").getString("id"));
        assertEquals("GymOn", preparedLocal.getJSONObject("rp").getString("name"));

        JSONObject httpsGet = new JSONObject("{\"challenge\":\"xyz\",\"rpId\":\"gym.example.com\"}");
        JSONObject preparedHttps = PasskeyPlugin.prepareOptions(httpsGet, false);
        assertEquals("gym.example.com", preparedHttps.getString("rpId"));
        assertFalse(PasskeyPlugin.isLoopbackRp(PasskeyPlugin.extractRpId(preparedHttps, false)));
    }

    @Test
    public void formatsClearActionableErrorsForNoCredentialAndAssetLinks() {
        String noCred = PasskeyPlugin.formatCredentialError("No credentials", "gym.example.com", false, true);
        assertTrue(noCred.contains("No saved passkeys"));
        assertTrue(noCred.contains("gym.example.com"));

        String localDal = PasskeyPlugin.formatCredentialError("The incoming request cannot be validated", "localhost", true, false);
        assertTrue(localDal.contains("assetlinks.json"));
        assertTrue(localDal.contains("localhost"));

        String domainDal = PasskeyPlugin.formatCredentialError("The incoming request cannot be validated", "gym.example.com", true, false);
        assertTrue(domainDal.contains("https://gym.example.com/.well-known/assetlinks.json"));
        assertTrue(domainDal.contains("com.gymon.app"));

        String timeout = PasskeyPlugin.formatCredentialError("The operation timed out.", "gym.example.com", false, false);
        assertEquals("The operation timed out.", timeout);
    }

    @Test
    public void buildsValidLoopbackWebAuthnRegistrationAndVerifiableEcdsaAssertion() throws Exception {
        KeyPairGenerator keyGen = KeyPairGenerator.getInstance("EC");
        keyGen.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair pair = keyGen.generateKeyPair();
        ECPublicKey pubKey = (ECPublicKey) pair.getPublic();

        byte[] credId = new byte[32];
        for (int index = 0; index < credId.length; index++) {
            credId[index] = (byte) (index + 1);
        }
        String credIdB64u = PasskeyPlugin.b64uEncode(credId);
        String regJson = PasskeyPlugin.buildRegistrationResponse(
            "localhost",
            "reg-challenge-123",
            credId,
            pubKey,
            true
        );
        JSONObject reg = new JSONObject(regJson);
        assertEquals(credIdB64u, reg.getString("id"));
        assertEquals("public-key", reg.getString("type"));

        JSONObject regResp = reg.getJSONObject("response");
        JSONObject regClientData = new JSONObject(
            new String(PasskeyPlugin.b64uDecode(regResp.getString("clientDataJSON")), StandardCharsets.UTF_8)
        );
        assertEquals("webauthn.create", regClientData.getString("type"));
        assertEquals("reg-challenge-123", regClientData.getString("challenge"));
        assertEquals("https://localhost", regClientData.getString("origin"));

        byte[] authData = PasskeyPlugin.b64uDecode(regResp.getString("authenticatorData"));
        byte[] expectedRpHash = MessageDigest.getInstance("SHA-256").digest("localhost".getBytes(StandardCharsets.UTF_8));
        byte[] actualRpHash = new byte[32];
        System.arraycopy(authData, 0, actualRpHash, 0, 32);
        assertArrayEquals(expectedRpHash, actualRpHash);
        assertEquals(0x45, authData[32] & 0xFF);
        assertEquals(32, ((authData[53] & 0xFF) << 8) | (authData[54] & 0xFF));

        byte[] attestation = PasskeyPlugin.b64uDecode(regResp.getString("attestationObject"));
        assertEquals(0xA3, attestation[0] & 0xFF);

        String authJson = PasskeyPlugin.buildAuthenticationResponse(
            "localhost",
            "login-challenge-456",
            credIdB64u,
            "dXNlci0x",
            7L,
            pair.getPrivate(),
            true
        );
        JSONObject auth = new JSONObject(authJson);
        assertEquals(credIdB64u, auth.getString("id"));
        JSONObject authResp = auth.getJSONObject("response");
        assertEquals("dXNlci0x", authResp.getString("userHandle"));

        byte[] clientDataBytes = PasskeyPlugin.b64uDecode(authResp.getString("clientDataJSON"));
        JSONObject authClientData = new JSONObject(new String(clientDataBytes, StandardCharsets.UTF_8));
        assertEquals("webauthn.get", authClientData.getString("type"));
        assertEquals("login-challenge-456", authClientData.getString("challenge"));
        assertEquals("https://localhost", authClientData.getString("origin"));

        byte[] assertAuthData = PasskeyPlugin.b64uDecode(authResp.getString("authenticatorData"));
        assertEquals(37, assertAuthData.length);
        assertEquals(0x05, assertAuthData[32] & 0xFF);
        assertEquals(7, assertAuthData[36] & 0xFF);

        byte[] sig = PasskeyPlugin.b64uDecode(authResp.getString("signature"));
        byte[] clientDataHash = MessageDigest.getInstance("SHA-256").digest(clientDataBytes);
        Signature verifier = Signature.getInstance("SHA256withECDSA");
        verifier.initVerify(pubKey);
        verifier.update(assertAuthData);
        verifier.update(clientDataHash);
        assertTrue(verifier.verify(sig));
    }
}
