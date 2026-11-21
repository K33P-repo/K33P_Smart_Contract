import React, { useEffect, useState } from 'react';
import apiService from '../services/api';
import Alert from '../components/Alert';
import Spinner from '../components/Spinner';

const Deposit = () => {
  const [walletNames, setWalletNames] = useState([]);
  const [walletName, setWalletName] = useState('');
  const [walletApi, setWalletApi] = useState(null);
  const [ownerAddress, setOwnerAddress] = useState('');
  const [loading, setLoading] = useState(false);
  const [alert, setAlert] = useState({ type: '', message: '' });

  useEffect(() => {
    const installedWallets = Object.keys(window.cardano || {}).filter(
      (name) => typeof window.cardano[name]?.enable === 'function'
    );
    setWalletNames(installedWallets);
    if (installedWallets.length === 1) setWalletName(installedWallets[0]);
  }, []);

  const connectWallet = async () => {
    try {
      const extension = window.cardano?.[walletName];
      if (!extension?.enable) throw new Error('Choose an installed Cardano wallet first');
      const api = await extension.enable();
      const addresses = await api.getUsedAddresses();
      if (!addresses?.length) throw new Error('The connected wallet has no used payment address');
      setWalletApi(api);
      setOwnerAddress(addresses[0]);
      setAlert({
        type: 'success',
        message: `Connected to ${walletName}. The backend will confirm this is the wallet registered to your account.`
      });
    } catch (error) {
      setWalletApi(null);
      setOwnerAddress('');
      setAlert({ type: 'danger', message: error.message || 'Could not connect to Cardano wallet' });
    }
  };

  const handleDeposit = async () => {
    if (!walletApi || !ownerAddress) {
      setAlert({ type: 'danger', message: 'Connect the Cardano wallet registered to your account first.' });
      return;
    }

    setLoading(true);
    setAlert({ type: '', message: '' });
    try {
      const response = await apiService.deposit(ownerAddress, walletApi);
      const result = response.data?.data;
      setAlert({
        type: 'success',
        message: `Confirmed 2 ADA owner-refundable deposit. Transaction: ${result?.txHash}; output: ${result?.outputIndex}.`
      });
    } catch (error) {
      setAlert({
        type: 'danger',
        message: error.response?.data?.message || error.message || 'Deposit failed.'
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card">
      <h1>Owner-Refundable ADA Deposit</h1>
      <Alert type={alert.type} message={alert.message} />

      <p>
        This sends exactly 2 ADA to the K33P Plutus V3 script with an inline datum
        bound to your Cardano wallet. Your wallet signs the transaction and is
        required to authorize a later refund.
      </p>
      <p>
        This is an ADA escrow deposit only. It does not complete identity signup
        or verify a zero-knowledge proof. Keep additional ADA in the wallet for
        transaction fees.
      </p>

      <div className="form-group">
        <label htmlFor="depositWallet">Cardano Wallet</label>
        <select
          id="depositWallet"
          value={walletName}
          onChange={(event) => {
            setWalletName(event.target.value);
            setWalletApi(null);
            setOwnerAddress('');
          }}
          disabled={loading}
        >
          <option value="">Choose a wallet</option>
          {walletNames.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" onClick={connectWallet} disabled={!walletName || loading}>
          {walletApi ? 'Reconnect Wallet' : 'Connect Wallet'}
        </button>
        {ownerAddress && <p>Connected address: {ownerAddress.slice(0, 18)}...</p>}
      </div>

      <button type="button" onClick={handleDeposit} disabled={!walletApi || loading}>
        {loading ? 'Waiting for wallet and confirmation...' : 'Deposit 2 ADA'}
      </button>
      {loading && <Spinner size="small" />}
    </div>
  );
};

export default Deposit;
