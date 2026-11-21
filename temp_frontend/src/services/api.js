import axios from 'axios';
import mockApiService from './mockApi';

// Define API URLs based on environment
const API_URL = process.env.NODE_ENV === 'production'
  ? process.env.REACT_APP_API_URL_PROD || 'https://k33p-backend-0kyx.onrender.com/api'
  : process.env.REACT_APP_API_URL_DEV || 'http://localhost:3001/api';

// Enable mock mode for development if specified
const ENABLE_MOCK_MODE = process.env.REACT_APP_ENABLE_MOCK_MODE === 'true';

// Create axios instance
const apiClient = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Add request interceptor to include auth token
apiClient.interceptors.request.use(
  config => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers['Authorization'] = `Bearer ${token}`;
    }
    return config;
  },
  error => {
    return Promise.reject(error);
  }
);

// Real API service methods
const realApiService = {
  // Auth endpoints
  signup: async (userData) => {
    // Map frontend form data to backend expected format
    const signupData = {
      userAddress: userData.walletAddress,
      userId: userData.userId,
      phoneNumber: userData.phone,
      senderWalletAddress: userData.walletAddress,
      pin: userData.verificationMethod === 'pin' ? userData.pin : undefined,
      biometricData: userData.verificationMethod === 'biometric' ? userData.biometricData : undefined,
      verificationMethod: userData.verificationMethod,
      biometricType: userData.verificationMethod === 'biometric' ? userData.biometricType : undefined
    };
    return apiClient.post('/api/signup', signupData);
  },
  signin: async (credentials) => {
    // Map frontend credentials to backend expected format
    const loginData = {
      walletAddress: credentials.walletAddress,
      phone: credentials.phone,
      proof: credentials.proof || 'simulated-zk-proof', // Simplified for demo
      commitment: credentials.commitment || 'simulated-zk-commitment' // Simplified for demo
    };
    return apiClient.post('/auth/login', loginData);
  },
  verifyToken: async () => {
    return apiClient.get('/auth/me');
  },
  
  // UTXO endpoints
  fetchUtxos: async (phoneHash) => {
    return apiClient.get(`/utxo/fetch/${phoneHash}`);
  },
  refund: async (refundData, walletApi) => {
    if (!walletApi?.signTx || !walletApi?.submitTx) {
      throw new Error('Connect a CIP-30 Cardano wallet to authorize this refund');
    }

    const preparedResponse = await apiClient.post('/utxo/refund', refundData);
    const prepared = preparedResponse.data?.data;
    if (!prepared?.txCbor || !prepared?.network) {
      throw new Error('Backend did not return a prepared refund transaction');
    }

    const expectedNetworkId = prepared.network === 'Mainnet' ? 1 : 0;
    if (await walletApi.getNetworkId() !== expectedNetworkId) {
      throw new Error(`Connect a ${prepared.network} wallet before signing this refund`);
    }

    const signedTx = await walletApi.signTx(prepared.txCbor, true);
    const txHash = await walletApi.submitTx(signedTx);
    return apiClient.post('/utxo/refund/confirm', { ...refundData, txHash });
  },
  deposit: async (ownerAddress, walletApi) => {
    if (!walletApi?.signTx || !walletApi?.submitTx) {
      throw new Error('Connect a CIP-30 Cardano wallet to authorize this deposit');
    }

    const preparedResponse = await apiClient.post('/utxo/deposit/prepare', { ownerAddress });
    const prepared = preparedResponse.data?.data;
    if (!prepared?.txCbor || !prepared?.network) {
      throw new Error('Backend did not return a prepared inline-datum deposit transaction');
    }

    const expectedNetworkId = prepared.network === 'Mainnet' ? 1 : 0;
    if (await walletApi.getNetworkId() !== expectedNetworkId) {
      throw new Error(`Connect a ${prepared.network} wallet before signing this deposit`);
    }

    const signedTx = await walletApi.signTx(prepared.txCbor, true);
    const txHash = await walletApi.submitTx(signedTx);
    return apiClient.post('/utxo/deposit/confirm', { ownerAddress, txHash });
  },
  getUserUtxos: async (ownerAddress) => {
    return apiClient.get('/utxo/user', { params: { ownerAddress } });
  },
  
  // Health check
  healthCheck: async () => {
    return apiClient.get('/health');
  }
};

// Determine which API service to use based on environment and configuration
const apiService = process.env.NODE_ENV !== 'production' && ENABLE_MOCK_MODE
  ? mockApiService
  : realApiService;

// Log which API service is being used
console.log(`Using ${process.env.NODE_ENV !== 'production' && ENABLE_MOCK_MODE ? 'MOCK' : 'REAL'} API service`);


export default apiService;