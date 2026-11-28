export const decompressRLE = (data: DataView, offset: number, length: number): number[] => {
    const pdata: number[] = [];
    while (offset < length) {
        const control = data.getUint8(offset);
        offset += 1;
        if ((control & 0x80) === 0x80) {
            const len = control & 0x7f;
            const value = data.getUint8(offset);
            offset += 1;
            for (let i = 0; i < len; i += 1) {
                pdata.push(value);
            }
        } else {
            for (let i = 0; i < control; i += 1) {
                pdata.push(data.getUint8(offset));
                offset += 1;
            }
        }
    }
    return pdata;
};
