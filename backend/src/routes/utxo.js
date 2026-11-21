// UTXO management routes for K33P Identity System
import express from 'express';
import { verifyToken } from '../middleware/auth.js';
import { hashPhone } from '../utils/hash.js';
import {
  fetchUtxos,
  fetchOwnerUtxos,
  normalizeCardanoAddress,
  prepareOwnerDepositTx,
  confirmOwnerDepositTx,
  prepareRefundTx,
  confirmRefundTx
} from '../utils/lucid.js';
import * as iagon from '../utils/iagon.js';
import { storageService } from '../services/storage-abstraction.js';
import { K33PError, ErrorCodes, SuccessCodes, asyncHandler, ResponseUtils } from '../middleware/error-handler.js';

const router = express.Router();

async function getAuthorizedOwnerAddress(userId, addressInput) {
  if (typeof addressInput !== 'string' || !addressInput.trim()) {
    throw new K33PError(ErrorCodes.VALIDATION_ERROR, 'A CIP-30 owner address is required');
  }
  const result = await storageService.findUser({ userId });
  if (!result.success || !result.data) {
    throw new K33PError(ErrorCodes.USER_NOT_FOUND, 'User not found');
  }

  const requestedAddress = normalizeCardanoAddress(addressInput);
  const registeredAddresses = [
    result.data.walletAddress,
    result.data.senderWalletAddress
  ].filter(Boolean).map((address) => {
    try {
      return normalizeCardanoAddress(address);
    } catch {
      return null;
    }
  });
  if (!registeredAddresses.includes(requestedAddress)) {
    throw new K33PError(ErrorCodes.UNAUTHORIZED, 'Connected wallet does not match the account wallet');
  }
  return requestedAddress;
}

/**
 * @route GET /api/utxo/fetch/:phoneHash
 * @desc Fetch UTXOs at script address by phone hash
 * @access Private
 */
router.get('/fetch/:phoneHash', verifyToken, async (req, res) => {
  try {
    const { phoneHash } = req.params;
    if (!phoneHash) {
      return ResponseUtils.error(res, ErrorCodes.MISSING_REQUIRED_FIELDS, null, 'Missing phone hash');
    }
    // Fetch UTXOs at script address
    const utxos = await fetchUtxos(phoneHash);
    res.status(200).json(utxos);
  } catch (error) {
    console.error('Fetch UTXOs error:', error);
    return ResponseUtils.error(res, ErrorCodes.SERVER_ERROR, error, 'Failed to fetch UTXOs');
  }
});

/**
 * @route POST /api/utxo/refund
 * @desc Issue a refund for a UTXO
 * @access Private
 */
router.post('/refund', verifyToken, asyncHandler(async (req, res) => {
  const { utxo, ownerAddress } = req.body;
  
  if (!utxo || !ownerAddress) {
    throw new K33PError(ErrorCodes.VALIDATION_ERROR, 'Missing required fields: utxo and ownerAddress');
  }
  
  const authorizedOwner = await getAuthorizedOwnerAddress(req.user.userId || req.user.id, ownerAddress);

  try {
    const prepared = await prepareRefundTx(authorizedOwner, utxo);
    ResponseUtils.success(
      res,
      SuccessCodes.OPERATION_SUCCESS,
      prepared,
      'Refund transaction prepared. Sign it with the owner Cardano wallet to authorize the spend.'
    );
  } catch (error) {
    console.error('Refund preparation error:', error);
    throw new K33PError(ErrorCodes.REFUND_FAILED, error instanceof Error ? error.message : 'Failed to prepare refund');
  }
}));

router.post('/refund/confirm', verifyToken, asyncHandler(async (req, res) => {
  const { utxo, ownerAddress, txHash } = req.body;
  if (!utxo || !ownerAddress || !txHash) {
    throw new K33PError(ErrorCodes.VALIDATION_ERROR, 'Missing required fields: utxo, ownerAddress, txHash');
  }

  const authorizedOwner = await getAuthorizedOwnerAddress(req.user.userId || req.user.id, ownerAddress);

  try {
    await confirmRefundTx(txHash, authorizedOwner, utxo);
    ResponseUtils.success(res, SuccessCodes.OPERATION_SUCCESS, { txHash }, 'Owner-signed refund confirmed');
  } catch (error) {
    console.error('Refund confirmation error:', error);
    throw new K33PError(ErrorCodes.REFUND_FAILED, error instanceof Error ? error.message : 'Failed to confirm refund');
  }
}));

router.post('/deposit/prepare', verifyToken, asyncHandler(async (req, res) => {
  if (process.env.ENABLE_CARDANO_DEPOSITS !== 'true') {
    return res.status(503).json({
      success: false,
      message: 'Cardano deposits are disabled until the Preprod round trip is verified.',
    });
  }
  const ownerAddress = await getAuthorizedOwnerAddress(
    req.user.userId || req.user.id,
    req.body?.ownerAddress,
  );
  const prepared = await prepareOwnerDepositTx(ownerAddress);
  ResponseUtils.success(
    res,
    SuccessCodes.OPERATION_SUCCESS,
    prepared,
    'Owner-refundable 2 ADA deposit prepared. Sign it with the connected Cardano wallet.',
  );
}));

router.post('/deposit/confirm', verifyToken, asyncHandler(async (req, res) => {
  if (process.env.ENABLE_CARDANO_DEPOSITS !== 'true') {
    return res.status(503).json({
      success: false,
      message: 'Cardano deposits are disabled until the Preprod round trip is verified.',
    });
  }
  const ownerAddress = await getAuthorizedOwnerAddress(
    req.user.userId || req.user.id,
    req.body?.ownerAddress,
  );
  const result = await confirmOwnerDepositTx(req.body?.txHash, ownerAddress);
  ResponseUtils.success(
    res,
    SuccessCodes.OPERATION_SUCCESS,
    result,
    'Owner-refundable inline-datum deposit confirmed on-chain.',
  );
}));

/**
 * @route POST /api/utxo/track
 * @desc Track a new UTXO in the database
 * @access Private
 */
router.post('/track', verifyToken, async (req, res) => {
  try {
    const { txHash, outputIndex, datum } = req.body;
    if (!txHash || outputIndex === undefined || !datum) {
      return ResponseUtils.error(res, ErrorCodes.MISSING_REQUIRED_FIELDS, null, 'Missing required fields');
    }
    // Check if UTXO already exists
    const existingUtxo = await iagon.findScriptUtxo({ txHash, outputIndex });
    if (existingUtxo) {
      return ResponseUtils.error(res, ErrorCodes.DUPLICATE_ENTRY, null, 'UTXO already tracked');
    }
    // Create UTXO in Iagon
    const scriptUtxo = await iagon.createScriptUtxo({ txHash, outputIndex, datum: JSON.stringify(datum), userId: req.user.id, refunded: false });
    res.status(201).json({ message: 'UTXO tracked successfully', scriptUtxo });
  } catch (error) {
    console.error('Track UTXO error:', error);
    return ResponseUtils.error(res, ErrorCodes.SERVER_ERROR, error, 'Failed to track UTXO');
  }
});

/**
 * @route GET /api/utxo/user
 * @desc Get all UTXOs for the current user
 * @access Private
 */
router.get('/user', verifyToken, async (req, res) => {
  try {
    const ownerAddress = await getAuthorizedOwnerAddress(req.user.userId || req.user.id, req.query.ownerAddress);
    const utxos = await fetchOwnerUtxos(ownerAddress);
    res.status(200).json(utxos);
  } catch (error) {
    console.error('Get user UTXOs error:', error);
    return ResponseUtils.error(res, ErrorCodes.SERVER_ERROR, error, 'Failed to get user UTXOs');
  }
});

/**
 * @route POST /api/utxo/deposit
 * @desc Create a new UTXO deposit
 * @access Private
 */
router.post('/deposit', verifyToken, async (req, res) => {
  res.status(410).json({
    success: false,
    message: 'This legacy endpoint only created simulated deposit records. Use /api/utxo/deposit/prepare and /api/utxo/deposit/confirm.',
  });
});

/**
 * @route GET /api/utxo/balance
 * @desc Get user's UTXO balance
 * @access Private
 */
router.get('/balance', verifyToken, async (req, res) => {
  try {
    // Get all UTXOs for the current user
    const utxos = await iagon.findScriptUtxos({ userId: req.user.id });
    
    // Calculate total balance
    let totalBalance = 0;
    let availableBalance = 0;
    let pendingBalance = 0;
    
    utxos.forEach(utxo => {
      try {
        const datum = JSON.parse(utxo.datum || '{}');
        const amount = parseFloat(datum.amount || 0);
        
        totalBalance += amount;
        
        if (utxo.refunded) {
          // Already refunded, don't count as available
        } else if (datum.status === 'pending') {
          pendingBalance += amount;
        } else {
          availableBalance += amount;
        }
      } catch (parseError) {
        console.warn('Failed to parse UTXO datum:', parseError);
      }
    });

    res.status(200).json({ 
      success: true,
      data: {
        totalBalance: totalBalance.toFixed(6),
        availableBalance: availableBalance.toFixed(6),
        pendingBalance: pendingBalance.toFixed(6),
        utxoCount: utxos.length
      }
    });
  } catch (error) {
    console.error('Balance error:', error);
    return ResponseUtils.error(res, ErrorCodes.SERVER_ERROR, error, 'Failed to get balance');
  }
});

/**
 * @route POST /api/utxo/history
 * @desc Get UTXO transaction history
 * @access Private
 */
router.post('/history', verifyToken, async (req, res) => {
  try {
    const { walletAddress, limit = 10, offset = 0 } = req.body;
    
    // Get user's UTXOs
    const utxos = await iagon.findScriptUtxos({ userId: req.user.id });
    
    // Filter by wallet address if provided
    let filteredUtxos = utxos;
    if (walletAddress) {
      filteredUtxos = utxos.filter(utxo => {
        try {
          const datum = JSON.parse(utxo.datum || '{}');
          return datum.walletAddress === walletAddress;
        } catch {
          return false;
        }
      });
    }
    
    // Sort by creation date (newest first)
    filteredUtxos.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    
    // Apply pagination
    const paginatedUtxos = filteredUtxos.slice(offset, offset + limit);
    
    // Format response
    const history = paginatedUtxos.map(utxo => {
      try {
        const datum = JSON.parse(utxo.datum || '{}');
        return {
          id: utxo.id,
          txHash: utxo.txHash,
          outputIndex: utxo.outputIndex,
          amount: datum.amount || 0,
          walletAddress: datum.walletAddress,
          status: datum.status || 'unknown',
          refunded: utxo.refunded,
          refundTxHash: utxo.refundTxHash,
          createdAt: utxo.createdAt,
          updatedAt: utxo.updatedAt
        };
      } catch {
        return {
          id: utxo.id,
          txHash: utxo.txHash,
          outputIndex: utxo.outputIndex,
          amount: 0,
          status: 'unknown',
          refunded: utxo.refunded,
          createdAt: utxo.createdAt
        };
      }
    });

    res.status(200).json({ 
      success: true,
      data: {
        history,
        pagination: {
          total: filteredUtxos.length,
          limit,
          offset,
          hasMore: offset + limit < filteredUtxos.length
        }
      }
    });
  } catch (error) {
    console.error('History error:', error);
    return ResponseUtils.error(res, ErrorCodes.SERVER_ERROR, error, 'Failed to get transaction history');
  }
});

export default router;