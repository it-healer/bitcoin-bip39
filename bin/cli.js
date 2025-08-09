#!/usr/bin/env node
import bip39 from 'bip39';
import * as ecc from 'tiny-secp256k1';
import { BIP32Factory } from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { checksum as descChecksum } from '@bitcoinerlab/descriptors';

const bip32 = BIP32Factory(ecc);

function parseArgs() {
    const [, , mnemonicArg, passArg = ''] = process.argv;
    const opts = { network: 'mainnet', watchonly: 'false' };
    for (const a of process.argv.slice(4)) {
        if (a.startsWith('--network=')) opts.network = a.split('=')[1];
        if (a.startsWith('--watchonly=')) opts.watchonly = a.split('=')[1];
    }
    if (!mnemonicArg || !bip39.validateMnemonic(mnemonicArg)) {
        throw new Error('Invalid or missing BIP39 mnemonic');
    }
    if (!['mainnet', 'testnet'].includes(opts.network)) {
        throw new Error('Network must be mainnet|testnet');
    }
    const watchOnly = String(opts.watchonly).toLowerCase() === 'true';
    return { mnemonic: mnemonicArg, passphrase: passArg, network: opts.network, watchOnly };
}

function networkOf(name) {
    return name === 'testnet' ? bitcoin.networks.testnet : bitcoin.networks.bitcoin;
}

function masterFingerprint(rootNode) {
    // fingerprint = первые 4 байта HASH160(compressed pubkey)
    const pubkey = rootNode.publicKey; // compressed
    const h160 = bitcoin.crypto.ripemd160(bitcoin.crypto.sha256(pubkey));
    return h160.slice(0, 4).toString('hex');
}

function accountNode(root, purpose, coinType) {
    // m / purpose' / coin_type' / account'  (account=0')
    return root.deriveHardened(purpose).deriveHardened(coinType).deriveHardened(0);
}

function originPrefix(fpr, purpose, coinType) {
    return `[${fpr}/${purpose}h/${coinType}h/0h]`;
}

function wrapDescriptor(kind, keyExpr) {
    // kind: 'pkh' | 'wpkh' | 'tr' | 'sh(wpkh(%s))'
    return kind.includes('%s') ? kind.replace('%s', keyExpr) : `${kind}(${keyExpr})`;
}

function withChecksum(desc) {
    const cs = descChecksum(desc);         // строгий алгоритм как у Core
    return `${desc}#${cs}`;
}

async function main() {
    try {
        const { mnemonic, passphrase, network, watchOnly } = parseArgs();

        // seed + root
        const seed = await bip39.mnemonicToSeed(mnemonic, passphrase);
        const net = networkOf(network);
        const root = BIP32Factory(ecc).fromSeed(seed, net);

        // fingerprint & coin type
        const fpr = masterFingerprint(root);
        const coinType = network === 'testnet' ? 1 : 0;

        // цели: BIP44/49/84/86
        const purposes = [
            { p: 44, wrap: 'pkh' },              // legacy 1...
            { p: 49, wrap: 'sh(wpkh(%s))' },     // nested segwit 3...
            { p: 84, wrap: 'wpkh' },             // bech32 bc1q...
            { p: 86, wrap: 'tr' },               // taproot bc1p...
        ];

        const rows = [];

        for (const { p, wrap } of purposes) {
            const acct = accountNode(root, p, coinType);
            const xprv = acct.toBase58();
            const xpub = acct.neutered().toBase58();

            const baseKey = watchOnly ? xpub : xprv;
            const origin = originPrefix(fpr, p, coinType);

            // external (0/*) и internal (1/*)
            const branches = [
                { change: 0, internal: false },
                { change: 1, internal: true },
            ];

            for (const b of branches) {
                const keyExpr = `${origin}${baseKey}/${b.change}/*`;
                const desc = wrapDescriptor(wrap, keyExpr);
                const descWithCs = withChecksum(desc);

                rows.push({
                    desc: descWithCs,
                    timestamp: Math.floor(Date.now() / 1000), // поставь «дату рождения» при восстановлении
                    active: true,
                    internal: !!b.internal,
                    range: [0, 999],
                    next_index: 0,
                    purpose: p
                });
            }
        }

        console.log(JSON.stringify({
            success: true,
            network,
            watchOnly,
            fingerprint: fpr,
            descriptors: rows
        }, null, 2));
    } catch (e) {
        console.error(JSON.stringify({ success: false, error: e.message || String(e) }));
        process.exit(1);
    }
}

main();