import React, { useState, useEffect, useContext } from 'react';
import apiService from '../services/api';
import { AuthContext } from '../context/AuthContext';
import Alert from '../components/Alert';
import Spinner from '../components/Spinner';

const Refund = () => {
  const [utxos, setUtxos] = useState([]);
  const [selectedUtxo, setSelectedUtxo] = useState(null);
  const [refundAddress, setRefundAddress] = useState('');
  const [cardanoWallet, setCardanoWallet] = useState(null);
  const [walletNames, setWalletNames] = useState([]);
  const [selectedWalletName, setSelectedWalletName] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetchingUtxos, setFetchingUtxos] = useState(false);
  const [alert, setAlert] = useState({ type: '', message: '' });
  // eslint-disable-next-line no-unused-vars
  const { currentUser } = useContext(AuthContext);

  // Fetch user's UTXOs on component mount
  useEffect(() => {
    const installedWallets = Object.keys(window.cardano || {}).filter(
      (name) => typeof window.cardano[name]?.enable === 'function'
    );
    setWalletNames(installedWallets);
    if (installedWallets.length === 1) setSelectedWalletName(installedWallets[0]);
  }, []);

  const connectCardanoWallet = async () => {
    try {
      const extension = window.cardano?.[selectedWalletName];
      if (!extension?.enable) throw new Error('Choose an installed Cardano wallet first');
      const walletApi = await extension.enable();
      const addresses = await walletApi.getUsedAddresses();
      if (!addresses?.length) throw new Error('The connected wallet has no used payment address');
      setCardanoWallet(walletApi);
      setRefundAddress(addresses[0]);
      setFetchingUtxos(true);
      const response = await apiService.getUserUtxos(addresses[0]);
      setUtxos(response.data?.data || response.data || []);
      setAlert({ type: 'success', message: `Connected to ${selectedWalletName}. Sign the refund in your wallet to authorize it.` });
    } catch (error) {
      setCardanoWallet(null);
      setRefundAddress('');
      setUtxos([]);
      setAlert({ type: 'danger', message: error.message || 'Could not connect to Cardano wallet' });
    } finally {
      setFetchingUtxos(false);
    }
  };

  const handleUtxoSelect = (utxo) => {
    setSelectedUtxo(utxo);
  };

  const handleRefund = async () => {
    if (!selectedUtxo || !refundAddress || !cardanoWallet) {
      setAlert({
        type: 'danger',
        message: 'Select a UTXO and connect the Cardano wallet recorded in its datum'
      });
      return;
    }

    setLoading(true);
    setAlert({ type: '', message: '' });

    try {
      const response = await apiService.refund({
        utxo: {
          txHash: selectedUtxo.txHash,
          outputIndex: selectedUtxo.outputIndex
        },
        ownerAddress: refundAddress
      }, cardanoWallet);
      const txHash = response.data?.data?.txHash || response.data?.txHash;

      setAlert({
        type: 'success',
        message: `Owner-signed refund confirmed. Transaction hash: ${txHash}`
      });

      // Remove the refunded UTXO from the list
      setUtxos(utxos.filter(utxo => 
        utxo.txHash !== selectedUtxo.txHash || 
        utxo.outputIndex !== selectedUtxo.outputIndex
      ));
      setSelectedUtxo(null);

    } catch (error) {
      console.error('Refund error:', error);
      setAlert({
        type: 'danger',
        message: error.response?.data?.message || error.message || 'Failed to issue refund. Please try again.'
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card">
      <h1>Refund UTXOs</h1>
      <Alert type={alert.type} message={alert.message} />

      <div className="form-group">
        <label htmlFor="cardanoWallet">Owner Cardano Wallet</label>
        <select
          id="cardanoWallet"
          value={selectedWalletName}
          onChange={(event) => {
            setSelectedWalletName(event.target.value);
            setCardanoWallet(null);
            setRefundAddress('');
            setUtxos([]);
          }}
          disabled={loading}
        >
          <option value="">Choose a wallet</option>
          {walletNames.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" onClick={connectCardanoWallet} disabled={!selectedWalletName || loading}>
          {cardanoWallet ? 'Reconnect Wallet' : 'Connect Wallet'}
        </button>
        {refundAddress && <p>Connected owner address: {refundAddress.slice(0, 18)}...</p>}
      </div>

      {fetchingUtxos && <div><p>Loading your script UTXOs...</p><Spinner /></div>}
      {!fetchingUtxos && !cardanoWallet && <p>Connect the Cardano wallet recorded in your account to load refundable UTXOs.</p>}
      {!fetchingUtxos && cardanoWallet && utxos.length === 0 && <p>No refundable script UTXOs were found for this wallet.</p>}

      {!fetchingUtxos && utxos.length > 0 && (
        <>
          <h2>Select a UTXO to Refund</h2>
          <div style={{ marginBottom: '20px' }}>
            {utxos.map((utxo, index) => (
              <div
                key={`${utxo.txHash}-${utxo.outputIndex}`}
                className="card"
                style={{
                  padding: '10px',
                  marginBottom: '10px',
                  cursor: 'pointer',
                  backgroundColor: selectedUtxo === utxo ? '#e6f7ff' : 'white'
                }}
                onClick={() => handleUtxoSelect(utxo)}
              >
                <p><strong>UTXO #{index + 1}</strong></p>
                <p><strong>Transaction Hash:</strong> {utxo.txHash.substring(0, 15)}...</p>
                <p><strong>Output Index:</strong> {utxo.outputIndex}</p>
                <p><strong>Amount:</strong> {utxo.amount || 'N/A'} ADA</p>
              </div>
            ))}
          </div>

          <button
            onClick={handleRefund}
            disabled={loading || !selectedUtxo || !refundAddress || !cardanoWallet}
          >
            {loading ? 'Processing Refund...' : 'Issue Refund'}
          </button>
          {loading && <Spinner size="small" />}
        </>
      )}
    </div>
  );
};

export default Refund;